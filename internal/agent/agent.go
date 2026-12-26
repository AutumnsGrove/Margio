package agent

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/AutumnsGrove/ink/internal/sync"
)

// Mirror states reported to the menu bar.
const (
	StatusStarting    = "starting"
	StatusSynced      = "synced"
	StatusUploading   = "uploading"
	StatusDownloading = "downloading"
	StatusPaused      = "paused"
	StatusError       = "error"
)

var (
	errGap      = errors.New("agent: mutation id gap")
	errMismatch = errors.New("agent: instance mismatch")
)

// Status is what the menu bar reads from status.json.
type Status struct {
	State       string `json:"state"`
	Message     string `json:"message"`
	Uploading   int    `json:"uploading"`
	Downloading int    `json:"downloading"`
	Conflicts   int    `json:"conflicts"`
	LastSyncAt  int64  `json:"last_sync_at,omitempty"`
	LastError   string `json:"last_error,omitempty"`
	Paused      bool   `json:"paused"`
	Folder      string `json:"folder"`
	Server      string `json:"server"`
	DeviceName  string `json:"device_name,omitempty"`
}

// Report is what one Sync pass did; counts only, never content or paths.
type Report struct {
	Pushed    int
	Pulled    int
	Conflicts int
	Failed    int
	Resynced  bool
}

type statEntry struct {
	size int64
	mod  int64
	hash string
}

// Agent is one folder mirror: the local replica, its outbox and cursor, and the HTTP transport.
type Agent struct {
	cfg       Config
	dir       string
	transport *Transport
	root      *os.Root
	state     State
	status    Status
	now       func() time.Time
	stats     map[string]statEntry
	hook      func(Status)
	dirty     bool
}

// New opens the mirror folder and loads the persisted state from dir/state.json.
func New(cfg Config, dir string) (*Agent, error) {
	if err := cfg.Validate(); err != nil {
		return nil, err
	}
	if err := os.MkdirAll(cfg.Folder, 0o750); err != nil {
		return nil, fmt.Errorf("create mirror folder: %w", err)
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, fmt.Errorf("create config dir: %w", err)
	}
	root, err := os.OpenRoot(cfg.Folder)
	if err != nil {
		return nil, fmt.Errorf("open mirror folder: %w", err)
	}
	st, err := loadState(filepath.Join(dir, "state.json"), cfg.DeviceName)
	if err != nil {
		_ = root.Close()
		return nil, err
	}
	a := &Agent{
		cfg:       cfg,
		dir:       dir,
		transport: NewTransport(cfg.Server, nil),
		root:      root,
		state:     st,
		now:       time.Now,
		stats:     map[string]statEntry{},
	}
	a.status = Status{
		State:      StatusStarting,
		Conflicts:  len(st.Conflicts),
		Folder:     cfg.Folder,
		Server:     cfg.Server,
		DeviceName: st.DeviceName,
	}
	return a, nil
}

// Close releases the mirror folder handle.
func (a *Agent) Close() error {
	if a.root == nil {
		return nil
	}
	return a.root.Close()
}

// SetStatusHook installs a callback invoked whenever the status changes (the daemon writes status.json).
func (a *Agent) SetStatusHook(fn func(Status)) {
	a.hook = fn
}

// Status returns the agent's current status.
func (a *Agent) Status() Status { return a.status }

func (a *Agent) updateStatus(fn func(*Status)) {
	fn(&a.status)
	a.status.Conflicts = len(a.state.Conflicts)
	if a.hook != nil {
		a.hook(a.status)
	}
}

// SetPaused pauses or resumes automatic syncing and updates the status.
func (a *Agent) SetPaused(paused bool) {
	a.updateStatus(func(s *Status) {
		s.Paused = paused
		if paused {
			s.State = StatusPaused
			s.Message = "Paused"
		} else if s.State == StatusPaused {
			s.State = StatusSynced
			s.Message = ""
		}
	})
}

// ClearConflicts dismisses the conflict notices in the menu bar.
func (a *Agent) ClearConflicts() {
	a.state.Conflicts = nil
	a.dirty = true
	a.updateStatus(func(s *Status) { s.Message = "" })
}

func (a *Agent) statePath() string { return filepath.Join(a.dir, "state.json") }

func (a *Agent) touch() { a.dirty = true }

func (a *Agent) flush() error {
	if !a.dirty {
		return nil
	}
	if err := saveState(a.statePath(), a.state); err != nil {
		return err
	}
	a.dirty = false
	return nil
}

// Sync is one push-then-pull pass: preflight, scan local, push, pull. On an instance mismatch (D58) it
// resyncs by snapshot diff instead of wiping local words.
func (a *Agent) Sync(ctx context.Context) (Report, error) {
	rep, err := a.syncOnce(ctx)
	if err != nil {
		a.updateStatus(func(s *Status) {
			s.State = StatusError
			s.LastError = truncateError(err)
			s.Uploading = 0
			s.Downloading = 0
		})
		_ = a.flush()
		return rep, err
	}
	a.updateStatus(func(s *Status) {
		s.State = StatusSynced
		s.Message = ""
		s.LastError = ""
		s.Uploading = 0
		s.Downloading = 0
		s.LastSyncAt = a.now().UnixMilli()
	})
	if err := a.flush(); err != nil {
		return rep, err
	}
	return rep, nil
}

func truncateError(err error) string {
	msg := err.Error()
	if len(msg) > 200 {
		msg = msg[:200]
	}
	return msg
}

func (a *Agent) syncOnce(ctx context.Context) (Report, error) {
	var rep Report
	if a.state.Epoch == "" {
		if err := a.bootstrap(ctx, &rep); err != nil {
			return rep, err
		}
	} else {
		mismatch, err := a.preflight(ctx)
		if err != nil {
			return rep, err
		}
		if mismatch {
			if err := a.resync(ctx, &rep); err != nil {
				return rep, err
			}
			return rep, nil
		}
	}
	if err := a.scanLocal(); err != nil {
		return rep, err
	}
	if len(a.state.Outbox) > 0 {
		n := len(a.state.Outbox)
		a.updateStatus(func(s *Status) {
			s.State = StatusUploading
			s.Uploading = n
			s.Message = fmt.Sprintf("Uploading %d %s", n, plural(n, "file"))
		})
	}
	if pushErr := a.pushPending(ctx, &rep); pushErr != nil {
		if errors.Is(pushErr, errGap) {
			if resyncErr := a.resync(ctx, &rep); resyncErr != nil {
				return rep, resyncErr
			}
			return rep, nil
		}
		return rep, pushErr
	}
	if pullErr := a.pull(ctx, &rep); pullErr != nil {
		if errors.Is(pullErr, errMismatch) {
			if resyncErr := a.resync(ctx, &rep); resyncErr != nil {
				return rep, resyncErr
			}
			return rep, nil
		}
		return rep, pullErr
	}
	return rep, nil
}

func plural(n int, word string) string {
	if n == 1 {
		return word
	}
	return word + "s"
}

// preflight checks the cursor fingerprint before pushing (D60): a different epoch, a head_seq below the
// cursor, or a log entry at the cursor that does not match cursorMark means the server was restored or
// rebuilt.
func (a *Agent) preflight(ctx context.Context) (bool, error) {
	after := a.state.Cursor - 1
	if after < 0 {
		after = 0
	}
	peek, err := a.transport.Since(ctx, after, 2)
	if err != nil {
		return false, err
	}
	if peek.Epoch != a.state.Epoch || peek.HeadSeq < a.state.Cursor {
		return true, nil
	}
	if a.state.Cursor > 0 && a.state.CursorMark != "" {
		found := false
		for _, op := range peek.Ops {
			if op.Seq != a.state.Cursor {
				continue
			}
			if markOf(op) != a.state.CursorMark {
				return true, nil
			}
			found = true
			break
		}
		if !found {
			return true, nil
		}
	}
	return false, nil
}

func (a *Agent) pushPending(ctx context.Context, rep *Report) error {
	for round := 0; round < 100; round++ {
		if len(a.state.Outbox) == 0 {
			return nil
		}
		batchSize := len(a.state.Outbox)
		if batchSize > sync.MaxBatchOps {
			batchSize = sync.MaxBatchOps
		}
		assigned := false
		for i := 0; i < batchSize; i++ {
			if a.state.Outbox[i].MutationID == 0 {
				a.state.LastMutationID++
				a.state.Outbox[i].MutationID = a.state.LastMutationID
				assigned = true
			}
		}
		if assigned {
			a.touch()
		}
		// Persist assigned ids before the network call: a lost response is replayed with the same id.
		if err := a.flush(); err != nil {
			return err
		}
		ops := make([]sync.Op, batchSize)
		for i := 0; i < batchSize; i++ {
			op := a.state.Outbox[i]
			ops[i] = sync.Op{
				MutationID: op.MutationID,
				Kind:       op.Kind,
				Path:       op.Path,
				BaseHash:   op.BaseHash,
				Content:    op.Content,
			}
		}
		a.updateStatus(func(s *Status) {
			s.State = StatusUploading
			s.Uploading = batchSize
			s.Message = fmt.Sprintf("Uploading %d %s", batchSize, plural(batchSize, "file"))
		})
		resp, err := a.transport.Push(ctx, sync.PushRequest{
			Device: sync.Device{ID: a.state.DeviceID, Name: a.state.DeviceName},
			Ops:    ops,
		})
		if err != nil {
			if isAPICode(err, "gap") {
				return errGap
			}
			return err
		}
		mismatch := a.state.Epoch != "" && resp.Epoch != "" && resp.Epoch != a.state.Epoch
		if a.state.Epoch == "" && resp.Epoch != "" {
			a.state.Epoch = resp.Epoch
			a.touch()
		}
		progressed := false
		for i := 0; i < len(ops) && i < len(resp.Results); i++ {
			res := resp.Results[i]
			idx := a.outboxIndex(ops[i].MutationID)
			if idx < 0 {
				continue
			}
			op := a.state.Outbox[idx]
			switch res.Result {
			case sync.ResultOK:
				a.applyPushOK(op, res)
				a.removeOutboxAt(idx)
				rep.Pushed++
				progressed = true
			case sync.ResultBlocked:
				// Nothing was applied; leave the op for another round.
			case sync.ResultConflict:
				if err := a.handleConflict(ctx, idx, res, rep); err != nil {
					_ = a.flush()
					return err
				}
				progressed = true
			default:
				a.handlePushFailure(op, res)
				a.removeOutboxAt(idx)
				rep.Failed++
				progressed = true
			}
		}
		if err := a.flush(); err != nil {
			return err
		}
		if mismatch {
			return errMismatch
		}
		if !progressed {
			return nil
		}
	}
	return errors.New("agent: push did not settle")
}

func (a *Agent) outboxIndex(mutationID int64) int {
	for i := range a.state.Outbox {
		if a.state.Outbox[i].MutationID == mutationID {
			return i
		}
	}
	return -1
}

func (a *Agent) pendingIndexForPath(path string) int {
	for i := range a.state.Outbox {
		if a.state.Outbox[i].Path == path {
			return i
		}
	}
	return -1
}

func (a *Agent) removeOutboxAt(idx int) {
	a.state.Outbox = append(a.state.Outbox[:idx], a.state.Outbox[idx+1:]...)
	a.touch()
}

func (a *Agent) busyPaths() map[string]bool {
	out := make(map[string]bool, len(a.state.Outbox))
	for _, op := range a.state.Outbox {
		out[op.Path] = true
	}
	return out
}

func (a *Agent) applyPushOK(op PendingOp, res sync.Result) {
	switch op.Kind {
	case sync.KindDelete:
		delete(a.state.Files, op.Path)
	case sync.KindCreate, sync.KindUpdate, sync.KindAppend:
		head := res.HeadHash
		local := op.LocalHash
		if head == "" {
			head = sync.Hash(op.Content)
		}
		if local == "" {
			local = sync.Hash(op.Content)
		}
		a.state.Files[op.Path] = FileState{HeadHash: head, LocalHash: local}
	default:
		delete(a.state.Files, op.Path)
	}
	delete(a.state.Skipped, op.Path)
	a.touch()
}

func (a *Agent) handlePushFailure(op PendingOp, res sync.Result) {
	reason := res.Reason
	if reason == "" {
		reason = res.Result
	}
	if op.Kind == sync.KindDelete {
		delete(a.state.Files, op.Path)
	}
	a.state.Skipped[op.Path] = op.LocalHash
	a.state.Conflicts = append(a.state.Conflicts, ConflictNotice{
		Path:    op.Path,
		Kind:    op.Kind,
		Reason:  reason,
		Message: "Could not sync a change: " + reason,
		At:      a.now().UnixMilli(),
	})
	a.touch()
}

func (a *Agent) addConflict(notice ConflictNotice) {
	a.state.Conflicts = append(a.state.Conflicts, notice)
	a.touch()
}

// noteLog reports whether a log entry concerns a markdown note (attachments are not mirrored).
func noteLog(e sync.LogEntry) bool {
	return e.Kind != sync.LogBlob && strings.HasSuffix(e.Path, ".md")
}
