package sync

import (
	"context"
	"errors"
	"fmt"
	"sort"
	"time"
)

// Engine is the pure sync core: Push, Since, Snapshot and Content over a Store. It holds no state of its
// own; two engines over the same store behave identically. now is injectable so tests get fixed stamps.
type Engine struct {
	store Store
	now   func() time.Time
}

// New builds an Engine over a store.
func New(store Store) *Engine {
	return &Engine{store: store, now: time.Now}
}

// WithClock returns a copy of the engine that reads time from now.
func (e *Engine) WithClock(now func() time.Time) *Engine {
	return &Engine{store: e.store, now: now}
}

func (e *Engine) stamp() int64 { return e.now().UnixMilli() }

// Push applies one device's batch (docs/BUILD.md §4, D56, D57). It runs inside one store transaction: the
// whole batch commits or nothing does. A malformed request or a gap in the device's mutation ids refuses
// the entire batch with ErrInvalid / ErrGap / ErrTooLarge; per-op outcomes — accepted, refused, conflicted
// or blocked — come back as a 200 with one Result per op in order.
//
// Order per path, not globally (D57): the first non-ok terminal result on a path marks that path blocked
// for the rest of the batch — later ops on the same path come back ResultBlocked without being applied —
// while ops on other paths are applied and ResultOK. Every op keeps the device's id counter contiguous: a
// blocked id is recorded as blocked, and a replayed blocked id is evaluated afresh rather than being
// answered from the ledger.
func (e *Engine) Push(ctx context.Context, req PushRequest) (PushResponse, error) {
	if req.Device.ID == "" {
		return PushResponse{}, wrapInvalid("device id is required")
	}
	if len(req.Ops) > MaxBatchOps {
		return PushResponse{}, fmt.Errorf("%w: %d ops in one batch (max %d)", ErrTooLarge, len(req.Ops), MaxBatchOps)
	}

	resp := PushResponse{Results: make([]Result, 0, len(req.Ops))}
	err := e.store.Update(ctx, func(tx Tx) error {
		epoch, err := tx.Epoch(ctx)
		if err != nil {
			return err
		}
		resp.Epoch = epoch
		ts := e.stamp()
		if err = tx.TouchDevice(ctx, req.Device, ts); err != nil {
			return err
		}
		last, err := tx.LastMutationID(ctx, req.Device.ID)
		if err != nil {
			return err
		}
		expected := last + 1
		blockedPaths := make(map[string]bool, len(req.Ops))

		for _, op := range req.Ops {
			if op.MutationID <= 0 {
				return wrapInvalid("mutation_id must be positive")
			}
			stored, err := tx.Mutation(ctx, req.Device.ID, op.MutationID)
			if err != nil {
				return err
			}
			switch {
			case stored != nil && stored.Terminal():
				// Idempotent replay: the stored result, no second version. A stored refusal still
				// blocks its path for the rest of this batch.
				resp.Results = append(resp.Results, *stored)
				if stored.Result != ResultOK {
					blockedPaths[stored.Path] = true
				}
				continue
			case stored != nil:
				// A blocked id sent again: nothing was applied the first time, so it is evaluated
				// afresh. The device counter does not move: the id is already below it.
				var res Result
				res, err = e.evaluateOpen(ctx, tx, req.Device, ts, op, blockedPaths)
				if err != nil {
					return err
				}
				if err = tx.RecordMutation(ctx, req.Device.ID, res, ts); err != nil {
					return err
				}
				resp.Results = append(resp.Results, res)
				continue
			case op.MutationID != expected:
				return fmt.Errorf("%w: got mutation %d, want %d", ErrGap, op.MutationID, expected)
			}

			res, err := e.evaluateOpen(ctx, tx, req.Device, ts, op, blockedPaths)
			if err != nil {
				return err
			}
			if err := tx.RecordMutation(ctx, req.Device.ID, res, ts); err != nil {
				return err
			}
			expected = op.MutationID + 1
			resp.Results = append(resp.Results, res)
		}
		return nil
	})
	if err != nil {
		return PushResponse{}, err
	}
	return resp, nil
}

// evaluateOpen applies one op unless its path is already blocked in this batch (D57): then the op is
// reported blocked, nothing is recorded against it and nothing changes. Any non-ok outcome blocks the path
// for the rest of the batch.
func (e *Engine) evaluateOpen(ctx context.Context, tx Tx, device Device, ts int64, op Op, blockedPaths map[string]bool) (Result, error) {
	if blockedPaths[op.Path] {
		return blocked(op), nil
	}
	res, err := e.apply(ctx, tx, device.ID, ts, op)
	if err != nil {
		return Result{}, err
	}
	if res.Result != ResultOK && res.Result != ResultBlocked {
		blockedPaths[op.Path] = true
	}
	return res, nil
}

// apply evaluates one op against the current state and, when it is acceptable, mints its version, its log
// row and the stores it needs, all inside the caller's transaction. It never returns ResultBlocked.
func (e *Engine) apply(ctx context.Context, tx Tx, device string, ts int64, op Op) (Result, error) {
	switch op.Kind {
	case KindCreate:
		return e.applyCreate(ctx, tx, device, ts, op)
	case KindUpdate:
		return e.applyUpdate(ctx, tx, device, ts, op)
	case KindAppend:
		return e.applyAppend(ctx, tx, device, ts, op)
	case KindDelete:
		return e.applyDelete(ctx, tx, device, ts, op)
	case KindMove:
		return e.applyMove(ctx, tx, device, ts, op)
	case KindBlobPut:
		return e.applyBlobPut(ctx, tx, device, ts, op)
	default:
		return refuse(op, ResultInvalid, "kind"), nil
	}
}

func (e *Engine) applyCreate(ctx context.Context, tx Tx, device string, ts int64, op Op) (Result, error) {
	if p := PathProblem(op.Path, true); p != "" {
		return refuse(op, ResultInvalid, p), nil
	}
	if len(op.Content) > MaxNoteBytes {
		return refuse(op, ResultTooLarge, "note"), nil
	}
	cur, err := tx.File(ctx, op.Path)
	if err != nil {
		return Result{}, err
	}
	if cur != nil && !cur.Deleted {
		return conflict(op, cur, "exists"), nil
	}
	return e.acceptNote(ctx, tx, device, ts, op, op.Content, LogCreate, "")
}

func (e *Engine) applyUpdate(ctx context.Context, tx Tx, device string, ts int64, op Op) (Result, error) {
	if p := PathProblem(op.Path, true); p != "" {
		return refuse(op, ResultInvalid, p), nil
	}
	if len(op.Content) > MaxNoteBytes {
		return refuse(op, ResultTooLarge, "note"), nil
	}
	cur, err := tx.File(ctx, op.Path)
	if err != nil {
		return Result{}, err
	}
	if cur == nil || cur.Deleted {
		return conflict(op, cur, "deleted"), nil
	}
	if op.BaseHash == "" || op.BaseHash != cur.HeadHash {
		return conflict(op, cur, "stale"), nil
	}
	return e.acceptNote(ctx, tx, device, ts, op, op.Content, LogUpdate, op.BaseHash)
}

// applyAppend is D56: append content verbatim to the current head, with no base_hash check. Nothing is
// overwritten, so there is nothing to conflict on. On a missing or tombstoned path, create_if_absent
// creates the note with content as its whole body; otherwise the result is not_found.
func (e *Engine) applyAppend(ctx context.Context, tx Tx, device string, ts int64, op Op) (Result, error) {
	if p := PathProblem(op.Path, true); p != "" {
		return refuse(op, ResultInvalid, p), nil
	}
	cur, err := tx.File(ctx, op.Path)
	if err != nil {
		return Result{}, err
	}
	if cur == nil || cur.Deleted {
		if !op.CreateIfAbsent {
			return refuse(op, ResultNotFound, "missing"), nil
		}
		if len(op.Content) > MaxNoteBytes {
			return refuse(op, ResultTooLarge, "note"), nil
		}
		return e.acceptNote(ctx, tx, device, ts, op, op.Content, LogCreate, "")
	}
	head, err := tx.NoteContent(ctx, cur.HeadHash)
	if err != nil {
		return Result{}, err
	}
	joined := head + op.Content
	if len(joined) > MaxNoteBytes {
		return refuse(op, ResultTooLarge, "note"), nil
	}
	return e.acceptNote(ctx, tx, device, ts, op, joined, LogUpdate, cur.HeadHash)
}

func (e *Engine) applyDelete(ctx context.Context, tx Tx, device string, ts int64, op Op) (Result, error) {
	if p := PathProblem(op.Path, true); p != "" {
		return refuse(op, ResultInvalid, p), nil
	}
	cur, err := tx.File(ctx, op.Path)
	if err != nil {
		return Result{}, err
	}
	if cur == nil || cur.Deleted {
		return conflict(op, cur, "deleted"), nil
	}
	if op.BaseHash == "" || op.BaseHash != cur.HeadHash {
		return conflict(op, cur, "stale"), nil
	}
	cur.Deleted = true
	cur.UpdatedAt = ts
	if err = tx.SaveFile(ctx, *cur); err != nil {
		return Result{}, err
	}
	if err = tx.AddVersion(ctx, Version{
		FileID: cur.ID, Hash: cur.HeadHash, Size: cur.Size, TS: ts, Device: device,
		ParentHash: op.BaseHash, Kind: LogDelete,
	}); err != nil {
		return Result{}, err
	}
	entry := LogEntry{TS: ts, Device: device, Path: op.Path, Kind: LogDelete, Deleted: true}
	seq, err := tx.AppendLog(ctx, entry)
	if err != nil {
		return Result{}, err
	}
	return Result{MutationID: op.MutationID, Result: ResultOK, Seq: seq, HeadHash: cur.HeadHash, Path: op.Path}, nil
}

// applyMove renames a live note: the destination gets a row with the same head, the source row becomes a
// tombstone, and the log carries one "move" entry whose Path is the destination and FromPath the source.
func (e *Engine) applyMove(ctx context.Context, tx Tx, device string, ts int64, op Op) (Result, error) {
	if p := PathProblem(op.Path, true); p != "" {
		return refuse(op, ResultInvalid, p), nil
	}
	if p := PathProblem(op.ToPath, true); p != "" {
		return refuse(op, ResultInvalid, "to_path_"+p), nil
	}
	if op.ToPath == op.Path {
		return refuse(op, ResultInvalid, "to_path_same"), nil
	}
	cur, err := tx.File(ctx, op.Path)
	if err != nil {
		return Result{}, err
	}
	if cur == nil || cur.Deleted {
		return conflict(op, cur, "deleted"), nil
	}
	if op.BaseHash == "" || op.BaseHash != cur.HeadHash {
		return conflict(op, cur, "stale"), nil
	}
	dest, err := tx.File(ctx, op.ToPath)
	if err != nil {
		return Result{}, err
	}
	if dest != nil {
		return conflict(op, dest, "exists"), nil
	}

	moved := File{
		Path: op.ToPath, Kind: FileNote, HeadHash: cur.HeadHash, Size: cur.Size,
		CreatedAt: cur.CreatedAt, UpdatedAt: ts,
	}
	movedRow, err := tx.CreateFile(ctx, moved)
	if err != nil {
		return Result{}, err
	}
	cur.Deleted = true
	cur.UpdatedAt = ts
	if err = tx.SaveFile(ctx, *cur); err != nil {
		return Result{}, err
	}
	if err = tx.AddVersion(ctx, Version{
		FileID: movedRow.ID, Hash: cur.HeadHash, Size: cur.Size, TS: ts, Device: device,
		ParentHash: op.BaseHash, Kind: LogMove,
	}); err != nil {
		return Result{}, err
	}
	entry := LogEntry{TS: ts, Device: device, Path: op.ToPath, FromPath: op.Path, Kind: LogMove, HeadHash: cur.HeadHash}
	seq, err := tx.AppendLog(ctx, entry)
	if err != nil {
		return Result{}, err
	}
	return Result{
		MutationID: op.MutationID, Result: ResultOK, Seq: seq, HeadHash: cur.HeadHash,
		Path: op.Path, ToPath: op.ToPath,
	}, nil
}

// applyBlobPut registers an attachment whose bytes were uploaded beforehand: the blob must exist with the
// declared hash, size and media type, or the op is invalid.
func (e *Engine) applyBlobPut(ctx context.Context, tx Tx, device string, ts int64, op Op) (Result, error) {
	if p := PathProblem(op.Path, false); p != "" {
		return refuse(op, ResultInvalid, p), nil
	}
	if !ValidHash(op.Hash) {
		return refuse(op, ResultInvalid, "hash"), nil
	}
	if op.Size < 0 || op.Size > MaxBlobBytes {
		return refuse(op, ResultTooLarge, "blob"), nil
	}
	if !ValidMediaType(op.MediaType) {
		return refuse(op, ResultInvalid, "media_type"), nil
	}
	blob, err := tx.Blob(ctx, op.Hash)
	if err != nil {
		if errors.Is(err, ErrNotFound) {
			return refuse(op, ResultInvalid, "blob_missing"), nil
		}
		return Result{}, err
	}
	if blob.Size != op.Size || blob.MediaType != op.MediaType {
		return refuse(op, ResultInvalid, "blob_mismatch"), nil
	}
	cur, err := tx.File(ctx, op.Path)
	if err != nil {
		return Result{}, err
	}
	if cur != nil && !cur.Deleted {
		return conflict(op, cur, "exists"), nil
	}

	var fileID int64
	if cur == nil {
		var row *File
		row, err = tx.CreateFile(ctx, File{
			Path: op.Path, Kind: FileAttachment, HeadHash: op.Hash, Size: blob.Size,
			CreatedAt: ts, UpdatedAt: ts,
		})
		if err != nil {
			return Result{}, err
		}
		fileID = row.ID
	} else {
		cur.HeadHash, cur.Size, cur.Deleted, cur.UpdatedAt = op.Hash, blob.Size, false, ts
		if err = tx.SaveFile(ctx, *cur); err != nil {
			return Result{}, err
		}
		fileID = cur.ID
	}
	if err = tx.AddVersion(ctx, Version{
		FileID: fileID, Hash: op.Hash, Size: blob.Size, TS: ts, Device: device, Kind: LogCreate,
	}); err != nil {
		return Result{}, err
	}
	seq, err := tx.AppendLog(ctx, LogEntry{
		TS: ts, Device: device, Path: op.Path, Kind: LogBlob, HeadHash: op.Hash,
	})
	if err != nil {
		return Result{}, err
	}
	return Result{MutationID: op.MutationID, Result: ResultOK, Seq: seq, HeadHash: op.Hash, Path: op.Path}, nil
}

// acceptNote stores the bytes, mints the version and appends the log row for an accepted note op. kind is
// LogCreate or LogUpdate (the versions table has no separate append kind: an append is an update whose
// parent is the head it appended to, D56).
func (e *Engine) acceptNote(
	ctx context.Context, tx Tx, device string, ts int64, op Op, content, kind, parentHash string,
) (Result, error) {
	hash := Hash(content)
	size := int64(len(content))
	if err := tx.PutNoteContent(ctx, hash, content); err != nil {
		return Result{}, err
	}
	cur, err := tx.File(ctx, op.Path)
	if err != nil {
		return Result{}, err
	}
	var fileID int64
	switch {
	case cur == nil:
		var row *File
		row, err = tx.CreateFile(ctx, File{
			Path: op.Path, Kind: FileNote, HeadHash: hash, Size: size, CreatedAt: ts, UpdatedAt: ts,
		})
		if err != nil {
			return Result{}, err
		}
		fileID = row.ID
	case cur.Deleted:
		// A tombstoned path re-created by note.create or a create-if-absent append: a fresh note on the
		// same row, with the history intact (docs/BUILD.md §3).
		cur.HeadHash, cur.Size, cur.Deleted, cur.UpdatedAt = hash, size, false, ts
		if err = tx.SaveFile(ctx, *cur); err != nil {
			return Result{}, err
		}
		fileID = cur.ID
	default:
		cur.HeadHash, cur.Size, cur.UpdatedAt = hash, size, ts
		if err = tx.SaveFile(ctx, *cur); err != nil {
			return Result{}, err
		}
		fileID = cur.ID
	}
	if err = tx.AddVersion(ctx, Version{
		FileID: fileID, Hash: hash, Size: size, TS: ts, Device: device, ParentHash: parentHash, Kind: kind,
	}); err != nil {
		return Result{}, err
	}
	seq, err := tx.AppendLog(ctx, LogEntry{
		TS: ts, Device: device, Path: op.Path, Kind: kind, HeadHash: hash,
	})
	if err != nil {
		return Result{}, err
	}
	return Result{MutationID: op.MutationID, Result: ResultOK, Seq: seq, HeadHash: hash, Path: op.Path}, nil
}

// Since returns the log entries after a cursor, oldest first, at most limit of them, and whether more
// remain. The epoch rides along so the client can spot a restored server (D58).
func (e *Engine) Since(ctx context.Context, after int64, limit int) (SinceResponse, error) {
	if after < 0 {
		return SinceResponse{}, wrapInvalid("cursor must not be negative")
	}
	if limit <= 0 {
		limit = DefaultLimit
	}
	if limit > MaxPullLimit {
		limit = MaxPullLimit
	}
	resp := SinceResponse{}
	err := e.store.View(ctx, func(tx Tx) error {
		epoch, err := tx.Epoch(ctx)
		if err != nil {
			return err
		}
		head, err := tx.HeadSeq(ctx)
		if err != nil {
			return err
		}
		entries, more, err := tx.LogSince(ctx, after, limit)
		if err != nil {
			return err
		}
		resp = SinceResponse{Epoch: epoch, HeadSeq: head, Ops: entries, More: more}
		return nil
	})
	if err != nil {
		return SinceResponse{}, err
	}
	return resp, nil
}

// Snapshot returns every live file and the current cursor, for a fresh device, a resync, or the client's
// restore diff (D58). A non-empty device asks for that device's next mutation id alongside (D59), so a
// client that just detected an instance mismatch can renumber its pending outbox from a value the server
// will accept.
func (e *Engine) Snapshot(ctx context.Context, device string) (Snapshot, error) {
	snap := Snapshot{}
	err := e.store.View(ctx, func(tx Tx) error {
		epoch, err := tx.Epoch(ctx)
		if err != nil {
			return err
		}
		head, err := tx.HeadSeq(ctx)
		if err != nil {
			return err
		}
		files, err := tx.LiveFiles(ctx)
		if err != nil {
			return err
		}
		sort.Slice(files, func(i, j int) bool { return files[i].Path < files[j].Path })
		snap = Snapshot{Epoch: epoch, HeadSeq: head, Files: files}
		if device != "" {
			last, err := tx.LastMutationID(ctx, device)
			if err != nil {
				return err
			}
			snap.NextMutationID = last + 1
		}
		return nil
	})
	if err != nil {
		return Snapshot{}, err
	}
	return snap, nil
}

// Content returns one stored note body by its hash — the merge base, head or incoming of a conflict.
func (e *Engine) Content(ctx context.Context, hash string) (string, error) {
	if !ValidHash(hash) {
		return "", wrapInvalid("hash")
	}
	var content string
	err := e.store.View(ctx, func(tx Tx) error {
		c, err := tx.NoteContent(ctx, hash)
		if err != nil {
			return err
		}
		content = c
		return nil
	})
	if err != nil {
		return "", err
	}
	return content, nil
}
