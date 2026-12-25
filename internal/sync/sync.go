// Package sync is the pure core of the sync engine (D2): the push/pull contract over an abstract store.
// Nothing here touches HTTP, SQLite or the filesystem; the engine is a set of transactions over a Store,
// and internal/sync's MemStore is the spike's in-process implementation of it. The SQLite store lands in S3.
//
// The contract shapes are in docs/BUILD.md §4 and the two gate decisions that amended them — note.append
// with create-if-absent (D56), per-path push ordering (D57) and the instance epoch (D58).
package sync

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"

	"github.com/AutumnsGrove/ink/internal/vault"
)

// Op kinds a push batch may carry.
const (
	KindCreate  = "note.create"
	KindUpdate  = "note.update"
	KindDelete  = "note.delete"
	KindMove    = "note.move"
	KindAppend  = "note.append"
	KindBlobPut = "blob.put"
)

// Per-op result codes. A ResultOK, ResultConflict, ResultNotFound, ResultInvalid or ResultTooLarge is
// terminal and recorded in the mutation ledger; ResultBlocked means nothing happened, is recorded only to
// keep the device's id counter contiguous, and is re-evaluated when the same id is sent again (D57).
const (
	ResultOK       = "ok"
	ResultConflict = "conflict"
	ResultNotFound = "not_found"
	ResultInvalid  = "invalid"
	ResultTooLarge = "too_large"
	ResultBlocked  = "blocked"
)

// File kinds, version and log kinds (docs/BUILD.md §3).
const (
	FileNote       = "note"
	FileAttachment = "attachment"

	LogCreate  = "create"
	LogUpdate  = "update"
	LogDelete  = "delete"
	LogMove    = "move"
	LogRestore = "restore"
	LogBlob    = "blob"
)

// Limits (docs/BUILD.md §6).
const (
	MaxNoteBytes  = 1 << 20
	MaxBlobBytes  = 64 << 20 // S3c (D101): fits the largest real attachment, a 47.1 MiB recording
	MaxPathBytes  = 512
	MaxBatchOps   = 200
	DefaultLimit  = 200
	MaxPullLimit  = 1000
	MaxBatchBody  = 100
	EpochHeader   = "X-Ink-Epoch"
	DeviceFS      = "fs"
	DeviceImport  = "import"
	DeviceReindex = "reindex"
	// DeviceRename is the reserved attribution for the mechanical wikilink rewrite a basename-changing
	// move writes into other notes (D70, G20); S8a's merge accepts these updates without asking.
	DeviceRename  = "rename"
	epochHexBytes = 16
)

// Sentinel errors. The HTTP layer maps them to the error codes in docs/BUILD.md §4.
var (
	// ErrInvalid is a request the contract refuses: a bad path, an unknown op kind, a malformed patch.
	ErrInvalid = errors.New("sync: invalid")
	// ErrGap refuses a whole push batch whose mutation ids are not contiguous for the device (D57).
	ErrGap = errors.New("sync: mutation id gap")
	// ErrTooLarge refuses a batch over the op limit.
	ErrTooLarge = errors.New("sync: too large")
	// ErrNotFound is a missing note body, blob or file row.
	ErrNotFound = errors.New("sync: not found")
)

// Op is one outbox entry as the device sends it.
type Op struct {
	MutationID     int64  `json:"mutation_id"`
	Kind           string `json:"kind"`
	Path           string `json:"path"`
	ToPath         string `json:"to_path,omitempty"`
	BaseHash       string `json:"base_hash,omitempty"`
	Content        string `json:"content,omitempty"`
	CreateIfAbsent bool   `json:"create_if_absent,omitempty"`
	Hash           string `json:"hash,omitempty"`
	Size           int64  `json:"size,omitempty"`
	MediaType      string `json:"media_type,omitempty"`
}

// Result is the outcome of one op. A conflict carries the path and the hashes the client needs to fetch
// its base and head; a "blocked" result means the op was not attempted because its path was already refused
// earlier in the same batch.
type Result struct {
	MutationID  int64  `json:"mutation_id"`
	Result      string `json:"result"`
	Seq         int64  `json:"seq,omitempty"`
	HeadHash    string `json:"head_hash,omitempty"`
	Path        string `json:"path,omitempty"`
	ToPath      string `json:"to_path,omitempty"`
	BaseHash    string `json:"base_hash,omitempty"`
	HeadDeleted bool   `json:"head_deleted,omitempty"`
	Reason      string `json:"reason,omitempty"`
}

// Terminal reports whether the result is recorded once and for all. A blocked result is not: nothing was
// applied, so the same id may be sent again and is evaluated afresh.
func (r Result) Terminal() bool { return r.Result != ResultBlocked }

// Device identifies the pushing replica.
type Device struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

// PushRequest is one batch of outbox entries from one device.
type PushRequest struct {
	Device Device `json:"device"`
	Ops    []Op   `json:"ops"`
}

// PushResponse is the per-op outcome, in the order the ops were sent.
type PushResponse struct {
	Epoch   string   `json:"epoch"`
	Results []Result `json:"results"`
}

// File is one row of the files table: a note or an attachment at a vault-relative path.
type File struct {
	ID        int64  `json:"-"`
	Path      string `json:"path"`
	Kind      string `json:"kind"`
	HeadHash  string `json:"head_hash"`
	Size      int64  `json:"size"`
	CreatedAt int64  `json:"-"`
	UpdatedAt int64  `json:"updated_at"`
	Deleted   bool   `json:"deleted"`
}

// Version is one history row (the versions table). Coalesce is not persisted: the engine sets it on a
// plain note.update so the store may fold the row into the previous update of the same device inside the
// 5-minute window (D61). Every other op (append, create, delete, move, restore, reindex) is a boundary.
type Version struct {
	FileID     int64
	Hash       string
	Size       int64
	TS         int64
	Device     string
	ParentHash string
	Kind       string
	Coalesce   bool
}

// LogEntry is one row of the append-only sync log; Seq is the monotonic cursor.
type LogEntry struct {
	Seq      int64  `json:"seq"`
	TS       int64  `json:"ts"`
	Device   string `json:"device"`
	Path     string `json:"path"`
	FromPath string `json:"from_path,omitempty"`
	Kind     string `json:"kind"`
	HeadHash string `json:"head_hash,omitempty"`
	Deleted  bool   `json:"deleted,omitempty"`
}

// SinceResponse is everything a device pulls after its cursor.
type SinceResponse struct {
	Epoch   string     `json:"epoch"`
	HeadSeq int64      `json:"head_seq"`
	Ops     []LogEntry `json:"ops"`
	More    bool       `json:"more"`
}

// Snapshot is the full live state, for a fresh device, a resync or the D58 restore diff. Files holds live
// files only (deleted == false); tombstones stay in the log and in the history. When the request names a
// device, NextMutationID is the id that device's next new op must carry: a restored server's device counter
// rolls back with everything else, and the client renumbers its pending outbox from here (D59).
type Snapshot struct {
	Epoch          string `json:"epoch"`
	HeadSeq        int64  `json:"head_seq"`
	Files          []File `json:"files"`
	NextMutationID int64  `json:"next_mutation_id,omitempty"`
}

// Blob is an attachment's bytes by content hash.
type Blob struct {
	Hash      string
	Size      int64
	MediaType string
	Data      []byte
}

// Store is the persistence boundary the engine needs. Update runs fn in one serialized write transaction
// that commits entirely or not at all; View runs fn against a consistent read snapshot. The SQLite store
// lands in S3 with the same shape: one writer, a reader pool, every mutation atomic per op.
type Store interface {
	View(ctx context.Context, fn func(Tx) error) error
	Update(ctx context.Context, fn func(Tx) error) error
}

// Tx is what the engine may do inside one transaction. Every method is scoped to the transaction it came
// from. RecordMutation advances the device's contiguous id counter; LogSince returns at most limit entries
// after the cursor and whether more remain; LiveFiles returns the live files sorted by path.
type Tx interface {
	Epoch(ctx context.Context) (string, error)
	HeadSeq(ctx context.Context) (int64, error)
	File(ctx context.Context, path string) (*File, error)
	// FileFold returns the live file whose case-folded path equals fold, or nil (D62, G16).
	FileFold(ctx context.Context, fold string) (*File, error)
	NoteContent(ctx context.Context, hash string) (string, error)
	Blob(ctx context.Context, hash string) (Blob, error)
	Mutation(ctx context.Context, device string, id int64) (*Result, error)
	LastMutationID(ctx context.Context, device string) (int64, error)
	TouchDevice(ctx context.Context, device Device, ts int64) error
	RecordMutation(ctx context.Context, device string, res Result, ts int64) error
	PutNoteContent(ctx context.Context, hash, content string) error
	CreateFile(ctx context.Context, f File) (*File, error)
	SaveFile(ctx context.Context, f File) error
	AddVersion(ctx context.Context, v Version) error
	AppendLog(ctx context.Context, e LogEntry) (int64, error)
	LogSince(ctx context.Context, after int64, limit int) ([]LogEntry, bool, error)
	LiveFiles(ctx context.Context) ([]File, error)
}

// Hash is the content address of a note: the lowercase hex SHA-256 of its exact bytes (docs/STANDARDS.md).
func Hash(content string) string {
	sum := sha256.Sum256([]byte(content))
	return hex.EncodeToString(sum[:])
}

// ValidHash reports whether s is a lowercase hex SHA-256.
func ValidHash(s string) bool {
	if len(s) != 64 {
		return false
	}
	for i := 0; i < len(s); i++ {
		c := s[i]
		if (c < '0' || c > '9') && (c < 'a' || c > 'f') {
			return false
		}
	}
	return true
}

// PathProblem names what is wrong with a vault-relative path, or returns "" when it is valid. The rules
// live in internal/vault (docs/BUILD.md §3, D62) so the engine, the store, the watcher and the importer all
// use one definition: UTF-8, NFC, '/'-separated, at most 512 bytes, no leading or trailing slash, no empty,
// '.' or '..' segment, no backslash or NUL; a note path ends in ".md" and keeps a name before the
// extension. Case-fold collisions against a live file are a store lookup, not a string rule.
func PathProblem(p string, note bool) string { return vault.PathProblem(p, note) }

// ValidMediaType reports whether the media type is one of the four image types v1 accepts, or the one
// audio type the attachments pass imports (S3c, D101).
func ValidMediaType(m string) bool {
	switch m {
	case "image/png", "image/jpeg", "image/webp", "image/gif", "audio/mp4":
		return true
	default:
		return false
	}
}

// conflict builds the conflict result for one op. reason is "exists", "stale" or "deleted".
func conflict(op Op, head *File, reason string) Result {
	res := Result{
		MutationID: op.MutationID,
		Result:     ResultConflict,
		Path:       op.Path,
		ToPath:     op.ToPath,
		BaseHash:   op.BaseHash,
		Reason:     reason,
	}
	switch {
	case head != nil:
		res.HeadHash = head.HeadHash
		res.HeadDeleted = head.Deleted
	case reason == "deleted":
		// No row at all for the path: nothing is live there, which reads to the client the same as a
		// tombstone — the edit is never dropped, it offers keep as a new note.
		res.HeadDeleted = true
	}
	return res
}

// refuse builds a terminal non-conflict refusal.
func refuse(op Op, result, reason string) Result {
	return Result{MutationID: op.MutationID, Result: result, Path: op.Path, ToPath: op.ToPath, Reason: reason}
}

// blocked builds the "nothing happened, this path was already refused in this batch" result.
func blocked(op Op) Result {
	return Result{MutationID: op.MutationID, Result: ResultBlocked, Path: op.Path}
}

// wrapInvalid wraps ErrInvalid with a short reason that names the problem and never a note's content.
func wrapInvalid(reason string) error {
	return fmt.Errorf("%w: %s", ErrInvalid, reason)
}
