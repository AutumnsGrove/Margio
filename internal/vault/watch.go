package vault

import (
	"context"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"strings"

	"github.com/fsnotify/fsnotify"
)

// Watcher reports markdown files that change on disk inside the vault directory, so the store can turn
// outside edits into `fs` versions (D8). It is deliberately dumb: it reports a vault-relative path and
// lets the caller decide what changed (the store compares hashes, so the app's own writes are no-ops and
// duplicate events cost one lookup).
type Watcher struct {
	dir      string
	fsw      *fsnotify.Watcher
	onChange func(relPath string)
}

// NewWatcher builds a watcher over dir and installs the watches for every folder that already exists, so
// a change made the moment NewWatcher returns is never missed. onChange is called from the watcher
// goroutine; it must not block for long (the store's reconcile is one serialized transaction).
func NewWatcher(dir string, onChange func(relPath string)) (*Watcher, error) {
	fsw, err := fsnotify.NewWatcher()
	if err != nil {
		return nil, err
	}
	w := &Watcher{dir: dir, fsw: fsw, onChange: onChange}
	if watchErr := w.watchTree(dir, false); watchErr != nil {
		_ = fsw.Close()
		return nil, watchErr
	}
	return w, nil
}

// Close releases the underlying fsnotify watcher.
func (w *Watcher) Close() error { return w.fsw.Close() }

// Run reports changes until ctx is cancelled. New folders are watched as they appear, and any markdown
// already inside them is reported so a file dropped into a folder created in the same breath is not missed.
func (w *Watcher) Run(ctx context.Context) error {
	for {
		select {
		case <-ctx.Done():
			return nil
		case ev, ok := <-w.fsw.Events:
			if !ok {
				return nil
			}
			w.handle(ev)
		case err, ok := <-w.fsw.Errors:
			if !ok {
				return nil
			}
			if errors.Is(err, fsnotify.ErrClosed) {
				return nil
			}
			// A watcher error is not fatal to the vault: the next event or the startup walk reconciles.
			_ = err
		}
	}
}

func (w *Watcher) handle(ev fsnotify.Event) {
	rel, err := filepath.Rel(w.dir, ev.Name)
	if err != nil || rel == "." || strings.HasPrefix(rel, "..") {
		return
	}
	rel = filepath.ToSlash(rel)
	if ev.Op&fsnotify.Create != 0 {
		if info, err := os.Stat(ev.Name); err == nil && info.IsDir() {
			_ = w.watchTree(ev.Name, true)
			return
		}
	}
	if ev.Op&(fsnotify.Create|fsnotify.Write|fsnotify.Remove|fsnotify.Rename) == 0 {
		return
	}
	if reportable(rel) {
		w.onChange(rel)
	}
}

// reportable is the filter: markdown notes only, no temp files, no dotfiles (which covers Obsidian's
// .obsidian folder and macOS resource forks).
func reportable(rel string) bool {
	base := filepath.Base(rel)
	if strings.HasPrefix(base, tempPrefix) || strings.HasPrefix(base, ".") {
		return false
	}
	for _, seg := range strings.Split(rel, "/") {
		if strings.HasPrefix(seg, ".") {
			return false
		}
	}
	return strings.HasSuffix(rel, ".md")
}

// watchTree adds a watch to dir and every folder under it. When report is true, markdown files already
// present are reported too.
func (w *Watcher) watchTree(dir string, report bool) error {
	return filepath.WalkDir(dir, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			// A subfolder that vanished mid-walk is fine; the folder this walk started from must exist.
			if errors.Is(err, os.ErrNotExist) && path != dir {
				return nil
			}
			return err
		}
		if !d.IsDir() {
			if report && strings.HasSuffix(d.Name(), ".md") {
				if rel, err := filepath.Rel(w.dir, path); err == nil {
					rel = filepath.ToSlash(rel)
					if reportable(rel) {
						w.onChange(rel)
					}
				}
			}
			return nil
		}
		if d.Name() != filepath.Base(w.dir) && strings.HasPrefix(d.Name(), ".") {
			return filepath.SkipDir
		}
		if err := w.fsw.Add(path); err != nil && !errors.Is(err, fsnotify.ErrClosed) {
			return err
		}
		return nil
	})
}
