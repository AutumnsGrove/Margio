package sync

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"maps"
	"slices"
	"sync"

	"github.com/AutumnsGrove/ink/internal/vault"
)

// MemStore is the spike's in-process Store: just the tables the engine needs, one mutex, and a transaction
// that runs against a copy and installs it only when the function returns nil — so a failed transaction
// leaves no partial state, which is how the tests prove the "one op, one commit" rule without SQLite. The
// SQLite store replaces it in S3 behind the same Store interface.
//
// Every transaction runs under the store's mutex, so transactions are strictly serial: one writer, like the
// real store (docs/STANDARDS.md).
type MemStore struct {
	mu   sync.Mutex
	data memData
}

// NewMemStore builds an empty store. An empty epoch mints a random 128-bit one, as ink.db's creation does
// (D58); tests pass a fixed value so expectations read plainly.
func NewMemStore(epoch string) *MemStore {
	if epoch == "" {
		buf := make([]byte, epochHexBytes)
		// crypto/rand.Read never returns an error on a supported platform; a short read is the only
		// failure mode and it is not survivable for an instance id.
		if _, err := rand.Read(buf); err != nil || len(buf) != epochHexBytes {
			panic("sync: cannot mint an instance epoch")
		}
		epoch = hex.EncodeToString(buf)
	}
	return &MemStore{data: memData{
		epoch:     epoch,
		files:     make(map[string]*File),
		contents:  make(map[string]string),
		blobs:     make(map[string]Blob),
		devices:   make(map[string]memDevice),
		mutations: make(map[memKey]Result),
	}}
}

// Epoch returns the store's instance epoch.
func (m *MemStore) Epoch() string {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.data.epoch
}

// PutBlob stores attachment bytes by their content hash and returns the blob (the S3 upload path's job in
// the real store; the spike's tests and the engine's blob.put need it).
func (m *MemStore) PutBlob(mediaType string, data []byte) Blob {
	sum := sha256.Sum256(data)
	b := Blob{Hash: hex.EncodeToString(sum[:]), Size: int64(len(data)), MediaType: mediaType, Data: data}
	m.mu.Lock()
	defer m.mu.Unlock()
	m.data.blobs[b.Hash] = b
	return b
}

// View runs fn against a consistent copy of the store.
func (m *MemStore) View(ctx context.Context, fn func(Tx) error) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	view := cloneData(m.data)
	return fn(&memTx{data: &view})
}

// Update runs fn in one serialized transaction: its changes install only if fn returns nil.
func (m *MemStore) Update(ctx context.Context, fn func(Tx) error) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	work := cloneData(m.data)
	if err := fn(&memTx{data: &work}); err != nil {
		return err
	}
	m.data = work
	return nil
}

type memData struct {
	epoch     string
	files     map[string]*File
	nextID    int64
	contents  map[string]string
	blobs     map[string]Blob
	versions  []Version
	log       []LogEntry
	devices   map[string]memDevice
	mutations map[memKey]Result
}

type memDevice struct {
	name           string
	lastMutationID int64
	lastSeen       int64
}

type memKey struct {
	device string
	id     int64
}

func cloneData(d memData) memData {
	files := make(map[string]*File, len(d.files))
	for k, v := range d.files {
		cp := *v
		files[k] = &cp
	}
	blobs := make(map[string]Blob, len(d.blobs))
	for k, v := range d.blobs {
		cp := v
		cp.Data = slices.Clone(v.Data)
		blobs[k] = cp
	}
	return memData{
		epoch:     d.epoch,
		files:     files,
		nextID:    d.nextID,
		contents:  maps.Clone(d.contents),
		blobs:     blobs,
		versions:  slices.Clone(d.versions),
		log:       slices.Clone(d.log),
		devices:   maps.Clone(d.devices),
		mutations: maps.Clone(d.mutations),
	}
}

// memTx is a transaction over a work copy; Update installs it only on success, View discards it. The
// pointer is load-bearing: the files map is shared by reference, so scalar fields and slices live on the
// same struct the store commits.
type memTx struct {
	data *memData
}

func (t *memTx) Epoch(context.Context) (string, error) { return t.data.epoch, nil }

func (t *memTx) HeadSeq(context.Context) (int64, error) {
	if n := len(t.data.log); n > 0 {
		return t.data.log[n-1].Seq, nil
	}
	return 0, nil
}

func (t *memTx) File(_ context.Context, path string) (*File, error) {
	f, ok := t.data.files[path]
	if !ok {
		return nil, nil
	}
	cp := *f
	return &cp, nil
}

func (t *memTx) FileFold(_ context.Context, fold string) (*File, error) {
	for _, f := range t.data.files {
		if !f.Deleted && vault.Fold(f.Path) == fold {
			cp := *f
			return &cp, nil
		}
	}
	return nil, nil
}

func (t *memTx) NoteContent(_ context.Context, hash string) (string, error) {
	c, ok := t.data.contents[hash]
	if !ok {
		return "", ErrNotFound
	}
	return c, nil
}

func (t *memTx) Blob(_ context.Context, hash string) (Blob, error) {
	b, ok := t.data.blobs[hash]
	if !ok {
		return Blob{}, ErrNotFound
	}
	b.Data = slices.Clone(b.Data)
	return b, nil
}

func (t *memTx) Mutation(_ context.Context, device string, id int64) (*Result, error) {
	r, ok := t.data.mutations[memKey{device: device, id: id}]
	if !ok {
		return nil, nil
	}
	return &r, nil
}

func (t *memTx) LastMutationID(_ context.Context, device string) (int64, error) {
	return t.data.devices[device].lastMutationID, nil
}

func (t *memTx) TouchDevice(_ context.Context, device Device, ts int64) error {
	d := t.data.devices[device.ID]
	if device.Name != "" {
		d.name = device.Name
	}
	d.lastSeen = ts
	t.data.devices[device.ID] = d
	return nil
}

func (t *memTx) RecordMutation(_ context.Context, device string, res Result, _ int64) error {
	t.data.mutations[memKey{device: device, id: res.MutationID}] = res
	d := t.data.devices[device]
	if res.MutationID > d.lastMutationID {
		d.lastMutationID = res.MutationID
	}
	t.data.devices[device] = d
	return nil
}

func (t *memTx) PutNoteContent(_ context.Context, hash, content string) error {
	if _, ok := t.data.contents[hash]; !ok {
		t.data.contents[hash] = content
	}
	return nil
}

func (t *memTx) CreateFile(_ context.Context, f File) (*File, error) {
	t.data.nextID++
	f.ID = t.data.nextID
	cp := f
	t.data.files[f.Path] = &cp
	out := f
	return &out, nil
}

func (t *memTx) SaveFile(_ context.Context, f File) error {
	// A row renamed in place keeps its id and moves to the new path key (case-only rename, D70).
	for p, existing := range t.data.files {
		if existing.ID == f.ID && p != f.Path {
			delete(t.data.files, p)
		}
	}
	cp := f
	t.data.files[f.Path] = &cp
	return nil
}

// AddVersion mirrors the store's D61 rule: a coalescable update by the same device inside five minutes of
// the path's previous coalescable update replaces that row's hash/size/ts in place. Any other row — an
// append, a create, a delete — closes the window and is never replaced.
func (t *memTx) AddVersion(_ context.Context, v Version) error {
	if v.Coalesce {
		for i := len(t.data.versions) - 1; i >= 0; i-- {
			last := &t.data.versions[i]
			if last.FileID != v.FileID {
				continue
			}
			if last.Coalesce && last.Device == v.Device && last.Kind == LogUpdate && v.TS >= last.TS && v.TS-last.TS < 5*60*1000 {
				last.Hash, last.Size, last.TS = v.Hash, v.Size, v.TS
				return nil
			}
			break
		}
	}
	t.data.versions = append(t.data.versions, v)
	return nil
}

func (t *memTx) AppendLog(_ context.Context, e LogEntry) (int64, error) {
	if n := len(t.data.log); n > 0 {
		e.Seq = t.data.log[n-1].Seq + 1
	} else {
		e.Seq = 1
	}
	t.data.log = append(t.data.log, e)
	return e.Seq, nil
}

func (t *memTx) LogSince(_ context.Context, after int64, limit int) ([]LogEntry, bool, error) {
	start := 0
	for start < len(t.data.log) && t.data.log[start].Seq <= after {
		start++
	}
	rest := t.data.log[start:]
	out := slices.Clone(rest)
	if out == nil {
		out = []LogEntry{}
	}
	if len(rest) > limit {
		return out[:limit], true, nil
	}
	return out, false, nil
}

func (t *memTx) LiveFiles(context.Context) ([]File, error) {
	out := make([]File, 0, len(t.data.files))
	for _, f := range t.data.files {
		if !f.Deleted {
			out = append(out, *f)
		}
	}
	return out, nil
}
