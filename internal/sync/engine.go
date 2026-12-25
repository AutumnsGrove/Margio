package sync

import (
	"context"
	"errors"
	"fmt"
	"sort"
	"time"

	"github.com/AutumnsGrove/ink/internal/vault"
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
		batch := &pushBatch{moves: make(map[string]*moveFix)}

		for _, op := range req.Ops {
			op = normaliseOp(op)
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
				res, err = e.evaluateOpen(ctx, tx, req.Device, ts, op, blockedPaths, batch)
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

			res, err := e.evaluateOpen(ctx, tx, req.Device, ts, op, blockedPaths, batch)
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

// pushBatch carries one Push call's state across its ops: a move that rewrote the destination note's
// self-links can be followed by this device's own queued edits on that destination, based on the
// pre-rewrite content chain (D92). The edits are rebased over every mechanical rewrite instead of being
// refused stale, and consecutive moves carry the original local hash chain forward.
type pushBatch struct {
	moves map[string]*moveFix
}

type moveStep struct {
	oldPath string
	newPath string
	pre     *vault.LinkResolver
	post    *vault.LinkResolver
}

type moveFix struct {
	// chain maps hashes of this device's locally authored (unrewritten) content chain to the server
	// head hash after the mechanical rewrites in steps.
	chain map[string]string
	steps []moveStep
}

func applyMoveSteps(steps []moveStep, content string) string {
	for _, st := range steps {
		content = vault.RewriteMovedLinksFrom(
			content, st.oldPath, st.newPath, st.oldPath, st.newPath, st.pre, st.post,
		)
	}
	return content
}

// evaluateOpen applies one op unless its path is already blocked in this batch (D57): then the op is
// reported blocked, nothing is recorded against it and nothing changes. Any non-ok outcome blocks the path
// for the rest of the batch.
func (e *Engine) evaluateOpen(ctx context.Context, tx Tx, device Device, ts int64, op Op, blockedPaths map[string]bool, batch *pushBatch) (Result, error) {
	if blockedPaths[op.Path] {
		return blocked(op), nil
	}
	res, err := e.apply(ctx, tx, device.ID, ts, op, batch)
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
func (e *Engine) apply(ctx context.Context, tx Tx, device string, ts int64, op Op, batch *pushBatch) (Result, error) {
	localBase := op.BaseHash
	var fix *moveFix
	if batch != nil && op.Kind != KindBlobPut {
		fix = batch.moves[op.Path]
	}
	var clientHash string
	if fix != nil && (op.Kind == KindUpdate || op.Kind == KindDelete || op.Kind == KindMove) {
		if mapped, ok := fix.chain[localBase]; ok {
			op.BaseHash = mapped
			if op.Kind == KindUpdate {
				clientHash = Hash(op.Content)
				op.Content = applyMoveSteps(fix.steps, op.Content)
				if len(op.Content) > MaxNoteBytes {
					return refuse(op, ResultTooLarge, "note"), nil
				}
			}
		}
	}
	var res Result
	var err error
	switch op.Kind {
	case KindCreate:
		res, err = e.applyCreate(ctx, tx, device, ts, op)
	case KindUpdate:
		res, err = e.applyUpdate(ctx, tx, device, ts, op)
	case KindAppend:
		res, err = e.applyAppend(ctx, tx, device, ts, op)
	case KindDelete:
		res, err = e.applyDelete(ctx, tx, device, ts, op)
	case KindMove:
		res, err = e.applyMove(ctx, tx, device, ts, op, batch, localBase)
	case KindBlobPut:
		res, err = e.applyBlobPut(ctx, tx, device, ts, op)
	default:
		res, err = refuse(op, ResultInvalid, "kind"), nil
	}
	if batch != nil && fix != nil {
		if res.Result == ResultOK {
			switch op.Kind {
			case KindUpdate:
				if clientHash != "" {
					fix.chain[clientHash] = res.HeadHash
				}
			case KindDelete:
				delete(batch.moves, op.Path)
			case KindMove:
				if batch.moves[op.Path] == fix {
					delete(batch.moves, op.Path)
				}
			}
		} else if op.Kind != KindMove && batch.moves[op.Path] == fix {
			// A refused op blocks this path for the rest of the batch; the chain is no longer consulted.
			delete(batch.moves, op.Path)
		}
	}
	return res, err
}

// normaliseOp brings an op's paths to NFC before anything looks at them (D62): a device that sent NFD
// (macOS) gets the normalised path back in its result and uses that spelling.
func normaliseOp(op Op) Op {
	op.Path = vault.Normalize(op.Path)
	if op.ToPath != "" {
		op.ToPath = vault.Normalize(op.ToPath)
	}
	return op
}

// foldConflict refuses a path whose case-folded form belongs to a different live file (D62): two paths
// that fold together would be one file on a case-insensitive macOS replica. The result is an ordinary
// conflict carrying the live file's head, so the client shows it on that note.
func foldConflict(ctx context.Context, tx Tx, op Op, path string) (Result, bool, error) {
	other, err := tx.FileFold(ctx, vault.Fold(path))
	if err != nil {
		return Result{}, false, err
	}
	if other != nil && other.Path != path {
		return conflict(op, other, "exists"), true, nil
	}
	return Result{}, false, nil
}

func (e *Engine) applyCreate(ctx context.Context, tx Tx, device string, ts int64, op Op) (Result, error) {
	if p := PathProblem(op.Path, true); p != "" {
		return refuse(op, ResultInvalid, p), nil
	}
	if len(op.Content) > MaxNoteBytes {
		return refuse(op, ResultTooLarge, "note"), nil
	}
	if res, hit, err := foldConflict(ctx, tx, op, op.Path); err != nil {
		return Result{}, err
	} else if hit {
		return res, nil
	}
	cur, err := tx.File(ctx, op.Path)
	if err != nil {
		return Result{}, err
	}
	if cur != nil && !cur.Deleted {
		return conflict(op, cur, "exists"), nil
	}
	return e.acceptNote(ctx, tx, device, ts, op, op.Content, LogCreate, "", false)
}

func (e *Engine) applyUpdate(ctx context.Context, tx Tx, device string, ts int64, op Op) (Result, error) {
	if p := PathProblem(op.Path, true); p != "" {
		return refuse(op, ResultInvalid, p), nil
	}
	if len(op.Content) > MaxNoteBytes {
		return refuse(op, ResultTooLarge, "note"), nil
	}
	if res, hit, err := foldConflict(ctx, tx, op, op.Path); err != nil {
		return Result{}, err
	} else if hit {
		return res, nil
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
	// D61: a plain update is eligible for the 5-minute same-device coalescing window.
	return e.acceptNote(ctx, tx, device, ts, op, op.Content, LogUpdate, op.BaseHash, true)
}

// applyAppend is D56: append content verbatim to the current head, with no base_hash check. Nothing is
// overwritten, so there is nothing to conflict on. On a missing or tombstoned path, create_if_absent
// creates the note with content as its whole body; otherwise the result is not_found.
func (e *Engine) applyAppend(ctx context.Context, tx Tx, device string, ts int64, op Op) (Result, error) {
	if p := PathProblem(op.Path, true); p != "" {
		return refuse(op, ResultInvalid, p), nil
	}
	if res, hit, err := foldConflict(ctx, tx, op, op.Path); err != nil {
		return Result{}, err
	} else if hit {
		return res, nil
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
		return e.acceptNote(ctx, tx, device, ts, op, op.Content, LogCreate, "", false)
	}
	head, err := tx.NoteContent(ctx, cur.HeadHash)
	if err != nil {
		return Result{}, err
	}
	joined := head + op.Content
	if len(joined) > MaxNoteBytes {
		return refuse(op, ResultTooLarge, "note"), nil
	}
	// An append keeps its own version (D61): each capture line is a moment in the journal's history.
	return e.acceptNote(ctx, tx, device, ts, op, joined, LogUpdate, cur.HeadHash, false)
}

func (e *Engine) applyDelete(ctx context.Context, tx Tx, device string, ts int64, op Op) (Result, error) {
	if p := PathProblem(op.Path, true); p != "" {
		return refuse(op, ResultInvalid, p), nil
	}
	if res, hit, err := foldConflict(ctx, tx, op, op.Path); err != nil {
		return Result{}, err
	} else if hit {
		return res, nil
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

// applyMove renames a live note (D10, D70). A basename-changing move rewrites incoming basename-only
// wikilinks in the other live notes, in the same transaction and the same log, one version per touched
// note attributed to DeviceRename. A case-only rename updates the note's own row in place; a tombstoned
// destination is revived on its existing row (D62: a tombstone does not collide).
func (e *Engine) applyMove(ctx context.Context, tx Tx, device string, ts int64, op Op, batch *pushBatch, localBase string) (Result, error) {
	if p := PathProblem(op.Path, true); p != "" {
		return refuse(op, ResultInvalid, p), nil
	}
	if p := PathProblem(op.ToPath, true); p != "" {
		return refuse(op, ResultInvalid, "to_path_"+p), nil
	}
	if op.ToPath == op.Path {
		return refuse(op, ResultInvalid, "to_path_same"), nil
	}
	if res, hit, err := foldConflict(ctx, tx, op, op.Path); err != nil {
		return Result{}, err
	} else if hit {
		return res, nil
	}
	sameFold := vault.Fold(op.ToPath) == vault.Fold(op.Path)
	if !sameFold {
		if res, hit, err := foldConflict(ctx, tx, op, op.ToPath); err != nil {
			return Result{}, err
		} else if hit {
			return res, nil
		}
	}
	var priorFix *moveFix
	if batch != nil {
		priorFix = batch.moves[op.Path]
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
	if dest != nil && !dest.Deleted && !sameFold {
		return conflict(op, dest, "exists"), nil
	}

	// Plan the link rewrite before the move changes what links resolve to (incoming links resolved to
	// the old path under the pre-move ranking).
	linkPlan, err := e.planLinkRewrites(ctx, tx, op.Path, op.ToPath)
	if err != nil {
		return Result{}, err
	}

	var movedRow File
	switch {
	case dest != nil && dest.Deleted:
		// The destination row is a tombstone: tombstone the source first (a fold-equal destination
		// may only become live once the source is not), then revive the destination row for the note.
		cur.Deleted = true
		cur.UpdatedAt = ts
		if err = tx.SaveFile(ctx, *cur); err != nil {
			return Result{}, err
		}
		dest.Kind = FileNote
		dest.HeadHash = cur.HeadHash
		dest.Size = cur.Size
		dest.Deleted = false
		dest.UpdatedAt = ts
		if err = tx.SaveFile(ctx, *dest); err != nil {
			return Result{}, err
		}
		movedRow = *dest
	case sameFold:
		// Case-only rename onto its own free path: the path_fold is unchanged, so the existing row is
		// updated in place.
		cur.Path = op.ToPath
		cur.UpdatedAt = ts
		if err = tx.SaveFile(ctx, *cur); err != nil {
			return Result{}, err
		}
		movedRow = *cur
	default:
		moved := File{
			Path: op.ToPath, Kind: FileNote, HeadHash: cur.HeadHash, Size: cur.Size,
			CreatedAt: cur.CreatedAt, UpdatedAt: ts,
		}
		var row *File
		row, err = tx.CreateFile(ctx, moved)
		if err != nil {
			return Result{}, err
		}
		movedRow = *row
		cur.Deleted = true
		cur.UpdatedAt = ts
		if err = tx.SaveFile(ctx, *cur); err != nil {
			return Result{}, err
		}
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
	for _, plan := range linkPlan.rewrites {
		if err = applyLinkRewrite(ctx, tx, plan, ts); err != nil {
			return Result{}, err
		}
	}
	// The moved note's own self-links are rewritten too, as a rename-attributed update on the
	// destination row after the move (D91). Other notes' plans stay ahead of it in the log.
	headHash := cur.HeadHash
	var newStep *moveStep
	if linkPlan.selfContent != "" {
		selfPlan := linkRewrite{
			file: movedRow, oldHash: cur.HeadHash, hash: Hash(linkPlan.selfContent), content: linkPlan.selfContent,
		}
		if err = applyLinkRewrite(ctx, tx, selfPlan, ts); err != nil {
			return Result{}, err
		}
		headHash = selfPlan.hash
		newStep = &moveStep{
			oldPath: op.Path, newPath: op.ToPath, pre: linkPlan.pre, post: linkPlan.post,
		}
	}
	if batch != nil {
		var chain map[string]string
		var steps []moveStep
		if priorFix != nil {
			chain = make(map[string]string, len(priorFix.chain)+1)
			for k, v := range priorFix.chain {
				chain[k] = v
			}
			steps = append(steps, priorFix.steps...)
		}
		if newStep != nil {
			steps = append(steps, *newStep)
		}
		if len(steps) > 0 {
			if chain == nil {
				chain = make(map[string]string)
			}
			for k, v := range chain {
				if v == cur.HeadHash {
					chain[k] = headHash
				}
			}
			if localBase != "" {
				chain[localBase] = headHash
			}
			batch.moves[op.ToPath] = &moveFix{chain: chain, steps: steps}
		}
	}
	return Result{
		MutationID: op.MutationID, Result: ResultOK, Seq: seq, HeadHash: headHash,
		Path: op.Path, ToPath: op.ToPath,
	}, nil
}

// moveLinkPlan is one move's planned link rewrites: other notes' incoming links, the moved note's own
// self-links, and the pre/post resolvers used to rebase a queued edit in the same push batch.
type moveLinkPlan struct {
	rewrites    []linkRewrite
	selfContent string
	pre         *vault.LinkResolver
	post        *vault.LinkResolver
}

// linkRewrite is one note whose incoming link rewriting is planned for a move.
type linkRewrite struct {
	file    File
	oldHash string
	hash    string
	content string
}

// planLinkRewrites finds the other live notes with wikilinks, embeds or internal markdown links that
// resolved to oldPath, and computes their rewritten content for the new path (D89). The scan is sorted by
// path so the versions and log rows a move writes are deterministic. A rewrite is only applied when the
// replacement resolves to the moved note after the move, never to another note; a note whose rewrite
// would exceed the size limit is left as written rather than refusing the move (D72).
func (e *Engine) planLinkRewrites(ctx context.Context, tx Tx, oldPath, newPath string) (*moveLinkPlan, error) {
	files, err := tx.LiveFiles(ctx)
	if err != nil {
		return nil, err
	}
	notes := make([]File, 0, len(files))
	contents := make(map[string]string, len(files))
	preTargets := make([]vault.FileTarget, 0, len(files))
	for _, f := range files {
		target := vault.FileTarget{Path: f.Path, Kind: f.Kind}
		if f.Kind == FileNote {
			content, readErr := tx.NoteContent(ctx, f.HeadHash)
			if readErr != nil {
				return nil, readErr
			}
			contents[f.Path] = content
			target.Aliases = vault.Parse(content).Aliases
			notes = append(notes, f)
		}
		preTargets = append(preTargets, target)
	}
	sort.Slice(notes, func(i, j int) bool { return notes[i].Path < notes[j].Path })
	postTargets := make([]vault.FileTarget, 0, len(preTargets))
	for _, t := range preTargets {
		if t.Path == oldPath {
			t.Path = newPath
		} else if t.Path == newPath {
			continue
		}
		postTargets = append(postTargets, t)
	}
	pre := vault.NewLinkResolver(preTargets)
	post := vault.NewLinkResolver(postTargets)

	var plans []linkRewrite
	for _, f := range notes {
		if f.Path == oldPath || f.Path == newPath {
			continue
		}
		content := contents[f.Path]
		touches := false
		for _, l := range vault.Parse(content).Links {
			if l.Kind != vault.KindWikilink && l.Kind != vault.KindEmbed && l.Kind != vault.KindMDLink {
				continue
			}
			if pre.Resolve(f.Path, l.DstRaw) == oldPath {
				touches = true
				break
			}
		}
		if !touches {
			continue
		}
		next := vault.RewriteMovedLinks(content, f.Path, oldPath, newPath, pre, post)
		if next == content || len(next) > MaxNoteBytes {
			continue
		}
		plans = append(plans, linkRewrite{
			file: f, oldHash: f.HeadHash, hash: Hash(next), content: next,
		})
	}
	selfContent := ""
	if content, ok := contents[oldPath]; ok {
		selfTouches := false
		for _, l := range vault.Parse(content).Links {
			if l.Kind != vault.KindWikilink && l.Kind != vault.KindEmbed && l.Kind != vault.KindMDLink {
				continue
			}
			if pre.Resolve(oldPath, l.DstRaw) == oldPath {
				selfTouches = true
				break
			}
		}
		if selfTouches {
			next := vault.RewriteMovedLinksFrom(content, oldPath, newPath, oldPath, newPath, pre, post)
			if next != content && len(next) <= MaxNoteBytes {
				selfContent = next
			}
		}
	}
	return &moveLinkPlan{rewrites: plans, selfContent: selfContent, pre: pre, post: post}, nil
}

// applyLinkRewrite writes one planned rewrite as a new version of the note, attributed to DeviceRename
// (G20's mechanical marker) so a later merge can accept it without asking.
func applyLinkRewrite(ctx context.Context, tx Tx, plan linkRewrite, ts int64) error {
	if err := tx.PutNoteContent(ctx, plan.hash, plan.content); err != nil {
		return err
	}
	updated := plan.file
	updated.HeadHash = plan.hash
	updated.Size = int64(len(plan.content))
	updated.UpdatedAt = ts
	if err := tx.SaveFile(ctx, updated); err != nil {
		return err
	}
	if err := tx.AddVersion(ctx, Version{
		FileID: updated.ID, Hash: plan.hash, Size: updated.Size, TS: ts, Device: DeviceRename,
		ParentHash: plan.oldHash, Kind: LogUpdate,
	}); err != nil {
		return err
	}
	_, err := tx.AppendLog(ctx, LogEntry{
		TS: ts, Device: DeviceRename, Path: updated.Path, Kind: LogUpdate, HeadHash: plan.hash,
	})
	return err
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
	if res, hit, err := foldConflict(ctx, tx, op, op.Path); err != nil {
		return Result{}, err
	} else if hit {
		return res, nil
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
	ctx context.Context, tx Tx, device string, ts int64, op Op, content, kind, parentHash string, coalesce bool,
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
		Coalesce: coalesce,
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
		if entries == nil {
			entries = []LogEntry{}
		}
		resp = SinceResponse{Epoch: epoch, HeadSeq: head, Ops: entries, More: more}
		return nil
	})
	if err != nil {
		return SinceResponse{}, err
	}
	if resp.Ops == nil {
		resp.Ops = []LogEntry{}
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
		if files == nil {
			files = []File{}
		}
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

// ApplyLocal records a change that came from the vault directory itself rather than a device's outbox:
// the filesystem watcher (device "fs", D8) or a rebuild from the directory (device "reindex"). The
// directory is the truth, so there is no mutation ledger and no conflict: content identical to the head
// is a no-op (that hash compare is what keeps the app's own writes from echoing back as fs versions),
// anything else becomes one version and one log row attributed to device. exists=false means the file is
// gone from the directory, which tombstones a live note.
func (e *Engine) ApplyLocal(ctx context.Context, device, path string, content []byte, exists bool) error {
	return e.ApplyLocalSource(ctx, device, path, func() ([]byte, bool, bool, error) {
		return content, exists, true, nil
	})
}

// LocalSource reports a vault path's on-disk state: the bytes, whether a file exists, and whether there
// is anything to apply at all. It runs inside the store's write transaction, so a disk read can never
// race an in-app write that is moving the file away in the same transaction.
type LocalSource func() (content []byte, exists, apply bool, err error)

// ApplyLocalBlob registers an attachment whose bytes are already in the blob store (S3c, D101): the
// same files row, version and sync_log entry a pushed blob.put makes, attributed to device (import for
// the attachments pass) with no device mutation record. A second call for the same live path and hash
// is a no-op, so a rerun of the import writes nothing.
func (e *Engine) ApplyLocalBlob(ctx context.Context, device, path, hash string, size int64, mediaType string) error {
	return e.store.Update(ctx, func(tx Tx) error {
		cur, err := tx.File(ctx, path)
		if err != nil {
			return err
		}
		if cur != nil && !cur.Deleted && cur.Kind == FileAttachment && cur.HeadHash == hash {
			return nil
		}
		res, err := e.applyBlobPut(ctx, tx, device, e.stamp(), Op{
			Kind: KindBlobPut, Path: path, Hash: hash, Size: size, MediaType: mediaType,
		})
		if err != nil {
			return err
		}
		switch res.Result {
		case ResultOK:
			return nil
		case ResultTooLarge:
			return fmt.Errorf("%w: %s", ErrTooLarge, res.Reason)
		default:
			return wrapInvalid(res.Reason)
		}
	})
}

// ApplyLocalSource is ApplyLocal with the on-disk read taken inside the write lock (see LocalSource).
func (e *Engine) ApplyLocalSource(ctx context.Context, device, path string, source LocalSource) error {
	path = vault.Normalize(path)
	if p := PathProblem(path, true); p != "" {
		return wrapInvalid(p)
	}
	return e.store.Update(ctx, func(tx Tx) error {
		content, exists, apply, err := source()
		if err != nil {
			return err
		}
		if !apply {
			return nil
		}
		return e.applyLocalInTx(ctx, tx, device, path, content, exists)
	})
}

func (e *Engine) applyLocalInTx(ctx context.Context, tx Tx, device, path string, content []byte, exists bool) error {
	ts := e.stamp()
	cur, err := tx.File(ctx, path)
	if err != nil {
		return err
	}
	if !exists {
		if cur == nil || cur.Deleted {
			return nil
		}
		cur.Deleted = true
		cur.UpdatedAt = ts
		if err = tx.SaveFile(ctx, *cur); err != nil {
			return err
		}
		if err = tx.AddVersion(ctx, Version{
			FileID: cur.ID, Hash: cur.HeadHash, Size: cur.Size, TS: ts, Device: device,
			ParentHash: cur.HeadHash, Kind: LogDelete,
		}); err != nil {
			return err
		}
		_, err = tx.AppendLog(ctx, LogEntry{TS: ts, Device: device, Path: path, Kind: LogDelete, Deleted: true})
		return err
	}
	text := string(content)
	hash := Hash(text)
	if cur != nil && !cur.Deleted && cur.HeadHash == hash {
		return nil // the app's own write: already the head, nothing to version
	}
	other, err := tx.FileFold(ctx, vault.Fold(path))
	if err != nil {
		return err
	}
	if other != nil && other.Path != path {
		return wrapInvalid("case_fold_collision")
	}
	op := Op{Kind: KindCreate, Path: path, Content: text}
	kind, parent := LogCreate, ""
	if cur != nil && !cur.Deleted {
		kind, parent = LogUpdate, cur.HeadHash
	}
	// D61: fs updates coalesce like any device; reindex versions never do.
	coalesce := device == DeviceFS && kind == LogUpdate
	_, err = e.acceptNote(ctx, tx, device, ts, op, text, kind, parent, coalesce)
	return err
}
