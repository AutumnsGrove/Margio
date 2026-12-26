package agent

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"sort"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/AutumnsGrove/ink/internal/sync"
	"github.com/AutumnsGrove/ink/internal/vault"
)

type localEntry struct {
	hash    string
	content string
	loaded  bool
}

// scanLocal walks the mirror folder and queues one outbox entry per changed, added or removed note. It
// compares against state.Files.LocalHash, so a folder that did not change produces no ops.
func (a *Agent) scanLocal() error {
	present := map[string]localEntry{}
	err := fs.WalkDir(a.root.FS(), ".", func(name string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if d.IsDir() {
			if name != "." && strings.HasPrefix(d.Name(), ".") {
				return fs.SkipDir
			}
			return nil
		}
		if strings.HasPrefix(d.Name(), ".") || !d.Type().IsRegular() {
			return nil
		}
		p := vault.Normalize(name)
		if !strings.HasSuffix(p, ".md") || sync.PathProblem(p, true) != "" {
			return nil
		}
		info, err := d.Info()
		if err != nil {
			return err
		}
		if cached, ok := a.stats[p]; ok && cached.size == info.Size() &&
			cached.mod == info.ModTime().UnixNano() && cached.hash != "" {
			present[p] = localEntry{hash: cached.hash}
			return nil
		}
		b, err := a.root.ReadFile(p)
		if err != nil {
			return err
		}
		content := string(b)
		if !utf8.ValidString(content) {
			return nil
		}
		h := sync.Hash(content)
		a.stats[p] = statEntry{size: info.Size(), mod: info.ModTime().UnixNano(), hash: h}
		present[p] = localEntry{hash: h, content: content, loaded: true}
		return nil
	})
	if err != nil {
		return fmt.Errorf("scan mirror: %w", err)
	}

	changed := false
	for _, p := range sortedKeys(present) {
		lf := present[p]
		if skippedHash, ok := a.state.Skipped[p]; ok {
			if skippedHash == lf.hash {
				continue
			}
			delete(a.state.Skipped, p)
			a.touch()
		}
		fsState, tracked := a.state.Files[p]
		if tracked && fsState.LocalHash == lf.hash {
			continue
		}
		if idx := a.pendingIndexForPath(p); idx >= 0 {
			op := a.state.Outbox[idx]
			if op.MutationID != 0 {
				// Already assigned: let the push finish before queueing more. If a delete is in flight
				// and the file reappeared, keep the new words as a conflict copy now; the delete will
				// still settle on the server and this copy uploads as a new note.
				if op.Kind == sync.KindDelete {
					content, err := a.contentFor(p, &lf)
					if err != nil {
						return err
					}
					if err := a.createConflictCopy(p, content, "File was recreated while a delete was pending: kept your copy"); err != nil {
						return err
					}
					if err := a.removeLocal(p); err != nil {
						return err
					}
					a.touch()
					changed = true
				}
				continue
			}
			switch op.Kind {
			case sync.KindDelete:
				// The file came back before the delete was sent: cancel the delete and compare to head.
				a.removeOutboxAt(idx)
				if tracked && fsState.HeadHash == lf.hash {
					a.state.Files[p] = FileState{HeadHash: fsState.HeadHash, LocalHash: lf.hash}
					a.touch()
					changed = true
					continue
				}
			case sync.KindCreate, sync.KindUpdate:
				content, err := a.contentFor(p, &lf)
				if err != nil {
					return err
				}
				a.state.Outbox[idx].Content = content
				a.state.Outbox[idx].LocalHash = lf.hash
				a.state.Files[p] = FileState{HeadHash: fsState.HeadHash, LocalHash: lf.hash}
				a.touch()
				changed = true
				continue
			}
		}

		fsState, tracked = a.state.Files[p]
		content, err := a.contentFor(p, &lf)
		if err != nil {
			return err
		}
		if tracked && fsState.HeadHash != "" {
			a.state.Outbox = append(a.state.Outbox, PendingOp{
				Kind:      sync.KindUpdate,
				Path:      p,
				BaseHash:  fsState.HeadHash,
				Content:   content,
				LocalHash: lf.hash,
			})
			a.state.Files[p] = FileState{HeadHash: fsState.HeadHash, LocalHash: lf.hash}
		} else {
			a.state.Outbox = append(a.state.Outbox, PendingOp{
				Kind:      sync.KindCreate,
				Path:      p,
				Content:   content,
				LocalHash: lf.hash,
			})
			a.state.Files[p] = FileState{LocalHash: lf.hash}
		}
		a.touch()
		changed = true
	}

	for _, p := range sortedKeys(a.state.Files) {
		if _, ok := present[p]; ok {
			continue
		}
		// A conflict copy written during this scan is on disk but was not in the walk's snapshot.
		if _, exists, err := a.readNote(p); err != nil {
			return err
		} else if exists {
			continue
		}
		fsState := a.state.Files[p]
		if fsState.LocalHash == "" {
			if fsState.HeadHash == "" {
				delete(a.state.Files, p)
				a.touch()
				changed = true
			}
			continue
		}
		if idx := a.pendingIndexForPath(p); idx >= 0 {
			op := a.state.Outbox[idx]
			if op.MutationID != 0 {
				continue
			}
			switch op.Kind {
			case sync.KindCreate:
				a.removeOutboxAt(idx)
				delete(a.state.Files, p)
				a.touch()
				changed = true
			case sync.KindUpdate:
				if op.BaseHash != "" {
					a.state.Outbox[idx].Kind = sync.KindDelete
					a.state.Outbox[idx].Content = ""
					a.state.Outbox[idx].LocalHash = ""
					a.state.Outbox[idx].BaseHash = fsState.HeadHash
					a.state.Files[p] = FileState{HeadHash: fsState.HeadHash}
					a.touch()
					changed = true
				} else {
					a.removeOutboxAt(idx)
					delete(a.state.Files, p)
					a.touch()
					changed = true
				}
			}
			continue
		}
		if fsState.HeadHash == "" {
			delete(a.state.Files, p)
			a.touch()
			changed = true
			continue
		}
		a.state.Outbox = append(a.state.Outbox, PendingOp{
			Kind:     sync.KindDelete,
			Path:     p,
			BaseHash: fsState.HeadHash,
		})
		a.state.Files[p] = FileState{HeadHash: fsState.HeadHash}
		a.touch()
		changed = true
	}
	if changed {
		return a.flush()
	}
	return nil
}

func (a *Agent) contentFor(p string, lf *localEntry) (string, error) {
	if lf.loaded {
		return lf.content, nil
	}
	b, err := a.root.ReadFile(p)
	if err != nil {
		return "", fmt.Errorf("read mirror note: %w", err)
	}
	content := string(b)
	h := sync.Hash(content)
	lf.hash = h
	lf.content = content
	lf.loaded = true
	// The modtime is unknown here; a zeroed entry forces the next scan to re-stat and re-read once.
	a.stats[p] = statEntry{hash: h}
	return content, nil
}

func (a *Agent) readNote(p string) (string, bool, error) {
	b, err := a.root.ReadFile(p)
	if errors.Is(err, os.ErrNotExist) {
		return "", false, nil
	}
	if err != nil {
		return "", false, fmt.Errorf("read mirror note: %w", err)
	}
	return string(b), true, nil
}

func (a *Agent) writeNote(p, content string) error {
	if prob := sync.PathProblem(p, true); prob != "" {
		return fmt.Errorf("invalid note path: %s", prob)
	}
	if len(content) > sync.MaxNoteBytes {
		return errors.New("note is larger than the 1 MiB limit")
	}
	dir := ""
	tmpName := ".ink-tmp-" + randHex(8)
	if idx := strings.LastIndex(p, "/"); idx >= 0 {
		dir = p[:idx]
		tmpName = dir + "/" + tmpName
		if err := a.root.MkdirAll(dir, 0o750); err != nil {
			return fmt.Errorf("create folder: %w", err)
		}
	}
	f, err := a.root.OpenFile(tmpName, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o644)
	if err != nil {
		return fmt.Errorf("create temp note: %w", err)
	}
	cleanup := func() { _ = a.root.Remove(tmpName) }
	if _, err := f.WriteString(content); err != nil {
		_ = f.Close()
		cleanup()
		return fmt.Errorf("write temp note: %w", err)
	}
	if err := f.Sync(); err != nil {
		_ = f.Close()
		cleanup()
		return fmt.Errorf("sync temp note: %w", err)
	}
	if err := f.Close(); err != nil {
		cleanup()
		return fmt.Errorf("close temp note: %w", err)
	}
	if err := a.root.Rename(tmpName, p); err != nil {
		cleanup()
		return fmt.Errorf("replace note: %w", err)
	}
	delete(a.stats, p)
	return nil
}

func (a *Agent) removeLocal(p string) error {
	err := a.root.Remove(p)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("remove mirror note: %w", err)
	}
	delete(a.stats, p)
	return nil
}

func randHex(n int) string {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		return fmt.Sprintf("%x", time.Now().UnixNano())
	}
	return hex.EncodeToString(b)
}

func sortedKeys[V any](m map[string]V) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

// conflictCopyPath builds the sibling path where the local words are kept: "Note (conflict
// YYYY-MM-DD HHMMSS).md", with a counter when needed. The stem is trimmed (by runes) to stay within
// the 512-byte vault path limit.
func conflictCopyPath(original, stamp string, n int) string {
	dir := ""
	base := original
	if idx := strings.LastIndex(original, "/"); idx >= 0 {
		dir = original[:idx+1]
		base = original[idx+1:]
	}
	stem := strings.TrimSuffix(base, ".md")
	suffix := " (conflict " + stamp
	if n > 0 {
		suffix += fmt.Sprintf(" %d", n)
	}
	suffix += ").md"
	budget := sync.MaxPathBytes - len(dir) - len(strings.ToValidUTF8(suffix, ""))
	if budget < 1 {
		budget = 1
	}
	if len(stem) > budget {
		runes := []rune(stem)
		for len(string(runes)) > budget && len(runes) > 0 {
			runes = runes[:len(runes)-1]
		}
		stem = string(runes)
	}
	return dir + stem + suffix
}

// createConflictCopy writes content beside the original note and queues a note.create for it, so both
// sides are kept and the local words still reach the server as a new note.
func (a *Agent) createConflictCopy(original, content, message string) error {
	stamp := a.now().Format("2006-01-02 150405")
	copyPath := ""
	for n := 0; n < 1000; n++ {
		candidate := conflictCopyPath(original, stamp, n)
		if sync.PathProblem(candidate, true) != "" {
			continue
		}
		if _, busy := a.state.Files[candidate]; busy {
			continue
		}
		if _, err := a.root.Lstat(candidate); err == nil {
			continue
		} else if !errors.Is(err, os.ErrNotExist) {
			return fmt.Errorf("check conflict copy name: %w", err)
		}
		copyPath = candidate
		break
	}
	if copyPath == "" {
		return errors.New("could not choose a conflict copy name")
	}
	if err := a.writeNote(copyPath, content); err != nil {
		return err
	}
	h := sync.Hash(content)
	a.state.Files[copyPath] = FileState{LocalHash: h}
	a.state.Outbox = append(a.state.Outbox, PendingOp{
		Kind:      sync.KindCreate,
		Path:      copyPath,
		Content:   content,
		LocalHash: h,
	})
	a.addConflict(ConflictNotice{
		Path:     original,
		CopyPath: copyPath,
		Message:  message,
		At:       a.now().UnixMilli(),
	})
	a.touch()
	return nil
}

func (a *Agent) handleConflict(ctx context.Context, idx int, res sync.Result, rep *Report) error {
	op := a.state.Outbox[idx]
	var serverContent string
	if !res.HeadDeleted && res.HeadHash != "" {
		c, err := a.transport.Content(ctx, res.HeadHash)
		if err != nil {
			return err
		}
		serverContent = c
	}
	if op.Kind == sync.KindDelete {
		existing, exists, err := a.readNote(op.Path)
		if err != nil {
			return err
		}
		if res.HeadDeleted {
			if exists {
				// The file reappeared after the delete was queued: keep those words as a new note.
				if err := a.createConflictCopy(op.Path, existing, "File was recreated while a delete was pending: kept your copy"); err != nil {
					return err
				}
				rep.Conflicts++
			}
			delete(a.state.Files, op.Path)
			if err := a.removeLocal(op.Path); err != nil {
				return err
			}
		} else {
			if exists && sync.Hash(existing) != sync.Hash(serverContent) {
				if err := a.createConflictCopy(op.Path, existing, "Deleted locally but changed here: kept your copy"); err != nil {
					return err
				}
				rep.Conflicts++
			}
			if err := a.writeNote(op.Path, serverContent); err != nil {
				return err
			}
			a.state.Files[op.Path] = FileState{HeadHash: res.HeadHash, LocalHash: sync.Hash(serverContent)}
			a.addConflict(ConflictNotice{
				Path:    op.Path,
				Kind:    op.Kind,
				Reason:  res.Reason,
				Message: "Deleted locally but changed on the server: kept the server copy",
				At:      a.now().UnixMilli(),
			})
			rep.Conflicts++
		}
		if i := a.outboxIndex(op.MutationID); i >= 0 {
			a.removeOutboxAt(i)
		}
		return nil
	}

	localWords := op.Content
	if existing, exists, err := a.readNote(op.Path); err != nil {
		return err
	} else if exists && sync.Hash(existing) != sync.Hash(serverContent) {
		localWords = existing
	}
	removeIdx := -1
	for i := range a.state.Outbox {
		if a.state.Outbox[i].MutationID == op.MutationID {
			removeIdx = i
			break
		}
	}
	if res.HeadDeleted {
		if err := a.createConflictCopy(op.Path, localWords, "Server deleted this note: kept your copy"); err != nil {
			return err
		}
		rep.Conflicts++
		if existing, exists, err := a.readNote(op.Path); err != nil {
			return err
		} else if exists && sync.Hash(existing) == sync.Hash(localWords) {
			if err := a.removeLocal(op.Path); err != nil {
				return err
			}
		}
		delete(a.state.Files, op.Path)
	} else {
		if err := a.writeNote(op.Path, serverContent); err != nil {
			return err
		}
		if sync.Hash(localWords) != sync.Hash(serverContent) {
			if err := a.createConflictCopy(op.Path, localWords, "Changed here and on the server: kept your copy beside it"); err != nil {
				return err
			}
			rep.Conflicts++
		}
		a.state.Files[op.Path] = FileState{HeadHash: res.HeadHash, LocalHash: sync.Hash(serverContent)}
	}
	if removeIdx >= 0 {
		a.removeOutboxAt(removeIdx)
	}
	return nil
}

func (a *Agent) fetchBodies(ctx context.Context, hashes []string) (map[string]string, error) {
	out := map[string]string{}
	var valid []string
	seen := map[string]bool{}
	for _, h := range hashes {
		if sync.ValidHash(h) && !seen[h] {
			seen[h] = true
			valid = append(valid, h)
		}
	}
	sort.Strings(valid)
	for i := 0; i < len(valid); i += sync.MaxBatchBody {
		end := min(i+sync.MaxBatchBody, len(valid))
		resp, err := a.transport.ContentsBatch(ctx, valid[i:end])
		if err != nil {
			return nil, err
		}
		for _, c := range resp.Contents {
			out[c.Hash] = c.Content
		}
		for _, h := range resp.Missing {
			if _, ok := out[h]; ok {
				continue
			}
			c, err := a.transport.Content(ctx, h)
			if err != nil {
				if isAPICode(err, "not_found") {
					continue
				}
				return nil, err
			}
			out[h] = c
		}
	}
	return out, nil
}

func (a *Agent) applyNoteBody(path, head, body string) error {
	p := vault.Normalize(path)
	if !strings.HasSuffix(p, ".md") || sync.PathProblem(p, true) != "" {
		return nil
	}
	h := sync.Hash(body)
	fsState, tracked := a.state.Files[p]
	existing, exists, err := a.readNote(p)
	if err != nil {
		return err
	}
	if exists {
		diskHash := sync.Hash(existing)
		if diskHash == h {
			a.state.Files[p] = FileState{HeadHash: head, LocalHash: diskHash}
			a.touch()
			return nil
		}
		// The file changed on disk after this pass scanned it (or is untracked): its words are not in
		// the outbox yet, so keep them beside the server body instead of overwriting them.
		if !tracked || fsState.LocalHash != diskHash {
			if err := a.createConflictCopy(p, existing, "Local edit raced with a server change: kept your copy"); err != nil {
				return err
			}
		}
	}
	if err := a.writeNote(p, body); err != nil {
		return err
	}
	a.state.Files[p] = FileState{HeadHash: head, LocalHash: h}
	a.touch()
	return nil
}

// applyServerDelete removes a locally mirrored note after the server deleted or moved it. If the bytes on
// disk differ from the last tracked local hash (an edit made after the scan), they are kept as a conflict
// copy first so no word is lost.
func (a *Agent) applyServerDelete(p, message string) error {
	existing, exists, err := a.readNote(p)
	if err != nil {
		return err
	}
	if exists {
		fsState, tracked := a.state.Files[p]
		if !tracked || fsState.LocalHash != sync.Hash(existing) {
			if err := a.createConflictCopy(p, existing, message); err != nil {
				return err
			}
		}
	}
	if err := a.removeLocal(p); err != nil {
		return err
	}
	delete(a.state.Files, p)
	a.touch()
	return nil
}

func (a *Agent) applyLogEntry(e sync.LogEntry, bodies map[string]string, busy map[string]bool) error {
	if !noteLog(e) {
		return nil
	}
	switch e.Kind {
	case sync.LogDelete:
		if busy[e.Path] {
			return nil
		}
		if err := a.applyServerDelete(e.Path, "Remote delete raced with a local edit: kept your copy"); err != nil {
			return err
		}
	case sync.LogMove:
		from := e.FromPath
		if from == "" || !strings.HasSuffix(from, ".md") || busy[from] {
			return nil
		}
		if err := a.applyServerDelete(from, "Remote move raced with a local edit: kept your copy"); err != nil {
			return err
		}
		if busy[e.Path] {
			return nil
		}
		if body, ok := bodies[e.HeadHash]; ok {
			return a.applyNoteBody(e.Path, e.HeadHash, body)
		}
		if fsState, ok := a.state.Files[e.Path]; ok && fsState.LocalHash == e.HeadHash {
			a.state.Files[e.Path] = FileState{HeadHash: e.HeadHash, LocalHash: e.HeadHash}
			a.touch()
			return nil
		}
		a.addConflict(ConflictNotice{
			Path:    e.Path,
			Kind:    e.Kind,
			Reason:  "missing content",
			Message: "Server content was missing for a move",
			At:      a.now().UnixMilli(),
		})
	case sync.LogCreate, sync.LogUpdate, sync.LogRestore:
		if busy[e.Path] || e.HeadHash == "" {
			return nil
		}
		if body, ok := bodies[e.HeadHash]; ok {
			return a.applyNoteBody(e.Path, e.HeadHash, body)
		}
		if fsState, ok := a.state.Files[e.Path]; ok && fsState.LocalHash == e.HeadHash {
			a.state.Files[e.Path] = FileState{HeadHash: e.HeadHash, LocalHash: e.HeadHash}
			a.touch()
			return nil
		}
		a.addConflict(ConflictNotice{
			Path:    e.Path,
			Kind:    e.Kind,
			Reason:  "missing content",
			Message: "Server content was missing for a change",
			At:      a.now().UnixMilli(),
		})
	case sync.LogBlob:
		return nil
	}
	return nil
}

func (a *Agent) pull(ctx context.Context, rep *Report) error {
	for range 100000 {
		page, err := a.transport.Since(ctx, a.state.Cursor, 200)
		if err != nil {
			return err
		}
		if a.state.Epoch != "" && (page.Epoch != a.state.Epoch || page.HeadSeq < a.state.Cursor) {
			return errMismatch
		}
		if a.state.Epoch == "" && page.Epoch != "" {
			a.state.Epoch = page.Epoch
			a.touch()
		}
		if len(page.Ops) == 0 {
			return nil
		}
		busy := a.busyPaths()
		need := map[string]bool{}
		for _, e := range page.Ops {
			if !noteLog(e) || e.Kind == sync.LogDelete || e.HeadHash == "" {
				continue
			}
			if e.Kind == sync.LogMove && (e.FromPath == "" || busy[e.FromPath]) {
				continue
			}
			if busy[e.Path] {
				continue
			}
			if fsState, ok := a.state.Files[e.Path]; ok &&
				fsState.LocalHash == e.HeadHash && fsState.HeadHash == e.HeadHash {
				continue
			}
			need[e.HeadHash] = true
		}
		bodies, err := a.fetchBodies(ctx, sortedKeys(need))
		if err != nil {
			return err
		}
		n := len(page.Ops)
		a.updateStatus(func(s *Status) {
			s.State = StatusDownloading
			s.Downloading = n
			s.Message = fmt.Sprintf("Downloading %d %s", n, plural(n, "change"))
		})
		for _, e := range page.Ops {
			if err := a.applyLogEntry(e, bodies, busy); err != nil {
				return err
			}
		}
		last := page.Ops[len(page.Ops)-1]
		a.state.Cursor = last.Seq
		a.state.CursorMark = markOf(last)
		a.touch()
		if err := a.flush(); err != nil {
			return err
		}
		rep.Pulled += len(page.Ops)
		if !page.More {
			return nil
		}
	}
	return nil
}

// bootstrap fills a new device from the server snapshot, keeping any pre-existing local file that
// differs as a conflict copy (first run on a folder that already has notes never loses them).
func (a *Agent) bootstrap(ctx context.Context, rep *Report) error {
	snap, err := a.transport.Snapshot(ctx, a.state.DeviceID)
	if err != nil {
		return err
	}
	snapNotes := map[string]sync.File{}
	hashes := map[string]bool{}
	for _, f := range snap.Files {
		if f.Kind != sync.FileNote || f.Deleted {
			continue
		}
		p := vault.Normalize(f.Path)
		if !strings.HasSuffix(p, ".md") || sync.PathProblem(p, true) != "" {
			continue
		}
		snapNotes[p] = f
		hashes[f.HeadHash] = true
	}
	bodies, err := a.fetchBodies(ctx, sortedKeys(hashes))
	if err != nil {
		return err
	}
	busy := a.busyPaths()
	for _, p := range sortedKeys(snapNotes) {
		if busy[p] {
			continue
		}
		f := snapNotes[p]
		content, ok := bodies[f.HeadHash]
		if !ok {
			a.addConflict(ConflictNotice{
				Path:    p,
				Kind:    sync.LogCreate,
				Reason:  "missing content",
				Message: "Server content was missing on first sync",
				At:      a.now().UnixMilli(),
			})
			continue
		}
		existing, exists, err := a.readNote(p)
		if err != nil {
			return err
		}
		switch {
		case !exists:
			if err := a.writeNote(p, content); err != nil {
				return err
			}
		case sync.Hash(existing) != f.HeadHash:
			if err := a.writeNote(p, content); err != nil {
				return err
			}
			if err := a.createConflictCopy(p, existing, "Local file differed from the server on first sync: kept your copy"); err != nil {
				return err
			}
			rep.Conflicts++
		}
		a.state.Files[p] = FileState{HeadHash: f.HeadHash, LocalHash: f.HeadHash}
		a.touch()
	}
	a.state.Epoch = snap.Epoch
	a.state.Cursor = snap.HeadSeq
	a.state.CursorMark = ""
	if snap.HeadSeq > 0 {
		tail, err := a.transport.Since(ctx, snap.HeadSeq-1, 1)
		if err != nil {
			return err
		}
		for _, e := range tail.Ops {
			if e.Seq == snap.HeadSeq {
				a.state.CursorMark = markOf(e)
			}
		}
	}
	next := snap.NextMutationID
	if next < 1 {
		next = 1
	}
	for i := range a.state.Outbox {
		a.state.Outbox[i].MutationID = next
		next++
	}
	a.state.LastMutationID = next - 1
	a.touch()
	return a.flush()
}

// resync answers an instance mismatch (D58, D59) by diffing against the snapshot instead of wiping:
// pending ops are renumbered and re-pushed, a restored-older server gets the local newer words back, and
// a rebuilt server's snapshot wins while differing local files are kept beside it as conflict copies.
func (a *Agent) resync(ctx context.Context, rep *Report) error {
	rep.Resynced = true
	snap, err := a.transport.Snapshot(ctx, a.state.DeviceID)
	if err != nil {
		return err
	}
	serverBehind := a.state.Cursor > snap.HeadSeq
	busy := a.busyPaths()
	priorPaths := sortedKeys(a.state.Files)
	snapNotes := map[string]sync.File{}
	hashes := map[string]bool{}
	for _, f := range snap.Files {
		if f.Kind != sync.FileNote || f.Deleted {
			continue
		}
		p := vault.Normalize(f.Path)
		if !strings.HasSuffix(p, ".md") || sync.PathProblem(p, true) != "" {
			continue
		}
		snapNotes[p] = f
		hashes[f.HeadHash] = true
	}
	bodies, err := a.fetchBodies(ctx, sortedKeys(hashes))
	if err != nil {
		return err
	}
	for _, p := range sortedKeys(snapNotes) {
		if busy[p] {
			continue
		}
		f := snapNotes[p]
		content, ok := bodies[f.HeadHash]
		if !ok {
			a.addConflict(ConflictNotice{
				Path:    p,
				Kind:    sync.LogCreate,
				Reason:  "missing content",
				Message: "Server content was missing during resync",
				At:      a.now().UnixMilli(),
			})
			continue
		}
		existing, exists, err := a.readNote(p)
		if err != nil {
			return err
		}
		localHash := ""
		if exists {
			localHash = sync.Hash(existing)
		}
		fsState, tracked := a.state.Files[p]
		if serverBehind {
			switch {
			case exists && localHash == f.HeadHash:
				a.state.Files[p] = FileState{HeadHash: f.HeadHash, LocalHash: localHash}
			case exists && localHash != f.HeadHash:
				a.state.Outbox = append(a.state.Outbox, PendingOp{
					Kind:      sync.KindUpdate,
					Path:      p,
					BaseHash:  f.HeadHash,
					Content:   existing,
					LocalHash: localHash,
				})
				a.state.Files[p] = FileState{HeadHash: f.HeadHash, LocalHash: localHash}
			case !exists && tracked && fsState.HeadHash != "":
				if a.pendingIndexForPath(p) < 0 {
					a.state.Outbox = append(a.state.Outbox, PendingOp{
						Kind:     sync.KindDelete,
						Path:     p,
						BaseHash: f.HeadHash,
					})
				}
				a.state.Files[p] = FileState{HeadHash: f.HeadHash}
			default:
				if err := a.writeNote(p, content); err != nil {
					return err
				}
				a.state.Files[p] = FileState{HeadHash: f.HeadHash, LocalHash: f.HeadHash}
			}
		} else {
			switch {
			case !exists:
				if err := a.writeNote(p, content); err != nil {
					return err
				}
			case localHash == f.HeadHash:
				// already matches the snapshot
			default:
				if err := a.writeNote(p, content); err != nil {
					return err
				}
				if err := a.createConflictCopy(p, existing, "Server changed during resync: kept your copy"); err != nil {
					return err
				}
				rep.Conflicts++
			}
			a.state.Files[p] = FileState{HeadHash: f.HeadHash, LocalHash: f.HeadHash}
		}
		a.touch()
	}

	for _, p := range priorPaths {
		if busy[p] || a.pendingIndexForPath(p) >= 0 {
			continue
		}
		if _, inSnap := snapNotes[p]; inSnap {
			continue
		}
		if _, still := a.state.Files[p]; !still {
			continue
		}
		if serverBehind {
			existing, exists, err := a.readNote(p)
			if err != nil {
				return err
			}
			if exists {
				h := sync.Hash(existing)
				delete(a.state.Files, p)
				a.state.Outbox = append(a.state.Outbox, PendingOp{
					Kind:      sync.KindCreate,
					Path:      p,
					Content:   existing,
					LocalHash: h,
				})
				a.state.Files[p] = FileState{LocalHash: h}
			} else {
				delete(a.state.Files, p)
			}
		} else {
			existing, exists, readErr := a.readNote(p)
			if readErr != nil {
				return readErr
			}
			if exists {
				fsState := a.state.Files[p]
				if fsState.LocalHash != sync.Hash(existing) {
					if err := a.createConflictCopy(p, existing, "Server removed this note during resync: kept your copy"); err != nil {
						return err
					}
					rep.Conflicts++
				}
			}
			if err := a.removeLocal(p); err != nil {
				return err
			}
			delete(a.state.Files, p)
		}
		a.touch()
	}

	next := snap.NextMutationID
	if next < 1 {
		next = 1
	}
	for i := range a.state.Outbox {
		a.state.Outbox[i].MutationID = next
		next++
	}
	a.state.LastMutationID = next - 1
	a.state.Epoch = snap.Epoch
	a.state.Cursor = snap.HeadSeq
	a.state.CursorMark = ""
	if snap.HeadSeq > 0 {
		tail, err := a.transport.Since(ctx, snap.HeadSeq-1, 1)
		if err != nil {
			return err
		}
		for _, e := range tail.Ops {
			if e.Seq == snap.HeadSeq {
				a.state.CursorMark = markOf(e)
			}
		}
	}
	a.touch()
	if err := a.flush(); err != nil {
		return err
	}
	if err := a.pushPending(ctx, rep); err != nil {
		return err
	}
	return a.pull(ctx, rep)
}
