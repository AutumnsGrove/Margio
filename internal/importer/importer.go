// Package importer plans and applies the one-way import of an existing markdown folder into the vault
// (S3b, D97). It is a pure walk-and-plan over the directory plus a thin apply loop over the sync
// engine's own local-write path, so an imported note is an ordinary version and log row attributed to
// the `import` device, and a second run is a no-op.
package importer

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strings"

	"github.com/AutumnsGrove/ink/internal/sync"
	"github.com/AutumnsGrove/ink/internal/vault"
)

// ErrBlocked is returned by Apply when the plan holds a collision; nothing is written.
var ErrBlocked = errors.New("importer: collisions block the import")

// Existing is one live note already in the vault: its path, head hash and frontmatter aliases.
type Existing struct {
	Path    string
	Hash    string
	Aliases []string
}

// Entry is one markdown candidate read from the source folder.
type Entry struct {
	RawPath string
	Content []byte
}

// Source is what Scan found in the folder: candidates to plan, the hidden trees and `thumbnails/` it
// skipped, and how many other files it left alone.
type Source struct {
	From         string
	Files        []Entry
	SkippedTrees []string
	NonMarkdown  int
}

// Note is one note to import, at its vault path (NFC) with its original bytes.
type Note struct {
	Path    string
	Content []byte
}

// Rename records a source name that was not NFC and the vault path it maps to.
type Rename struct {
	From string
	To   string
}

// Collision is a path that cannot be imported safely: it folds to the same vault path as another source
// note or an existing vault note (`case_fold`), or the path is in the vault with different bytes
// (`exists`). Any collision blocks Apply.
type Collision struct {
	Path   string
	Other  string
	Reason string
}

// Invalid is a source note that was left out: a path problem (`empty_name`, `too_long`, …) or a body over
// the note size limit (`note_too_large`). It is reported, not blocking.
type Invalid struct {
	Path   string
	Reason string
}

// Report is the dry-run answer: what an import would do, and what it saw.
type Report struct {
	From                  string
	Found                 int
	Notes                 []Note
	Identical             []string
	Collisions            []Collision
	Invalid               []Invalid
	Renamed               []Rename
	SkippedTrees          []string
	NonMarkdown           int
	UnresolvedNotes       int
	UnresolvedAttachments int
	DataviewBlocks        int
	DataviewNotes         int
}

// Blocking reports whether collisions make an apply unsafe. Invalid entries are skipped, not blocking.
func (r Report) Blocking() bool { return len(r.Collisions) > 0 }

// ExistingFromVault reads the live notes straight from the vault directory (the truth, D8) without
// opening the database: a dry run never touches or creates the store (D97). A missing directory is an
// empty vault. Dot-prefixed entries and non-markdown files are skipped, paths are NFC and aliases come
// from each note's frontmatter.
func ExistingFromVault(vaultDir string) ([]Existing, error) {
	var out []Existing
	var walk func(rel string) error
	walk = func(rel string) error {
		dir := vaultDir
		if rel != "" {
			dir = filepath.Join(vaultDir, filepath.FromSlash(rel))
		}
		entries, err := os.ReadDir(dir)
		if err != nil {
			if rel == "" && errors.Is(err, os.ErrNotExist) {
				return nil
			}
			return err
		}
		for _, e := range entries {
			name := e.Name()
			child := name
			if rel != "" {
				child = rel + "/" + name
			}
			if e.IsDir() {
				if strings.HasPrefix(name, ".") {
					continue
				}
				if err := walk(child); err != nil {
					return err
				}
				continue
			}
			if !e.Type().IsRegular() || strings.HasPrefix(name, ".") || !strings.HasSuffix(name, ".md") {
				continue
			}
			content, err := os.ReadFile(filepath.Join(vaultDir, filepath.FromSlash(child)))
			if err != nil {
				return err
			}
			out = append(out, Existing{
				Path:    vault.Normalize(child),
				Hash:    sync.Hash(string(content)),
				Aliases: vault.Parse(string(content)).Aliases,
			})
		}
		return nil
	}
	if err := walk(""); err != nil {
		return nil, err
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Path < out[j].Path })
	return out, nil
}

// MapPath turns a source relative path into its vault path (NFC, D62) or names its problem.
func MapPath(raw string) (string, string) {
	p := vault.Normalize(raw)
	if problem := vault.PathProblem(p, true); problem != "" {
		return p, problem
	}
	return p, ""
}

// Scan walks the source folder. Any dot-prefixed directory and `thumbnails/` are skipped whole (D97);
// only regular files ending in `.md` are candidates; everything else (dot files, attachments, symlinks)
// is counted as non-markdown and left alone.
func Scan(dir string) (Source, error) {
	info, err := os.Stat(dir)
	if err != nil {
		return Source{}, err
	}
	if !info.IsDir() {
		return Source{}, fmt.Errorf("importer: %s is not a directory", dir)
	}
	src := Source{From: dir}
	var walk func(rel string) error
	walk = func(rel string) error {
		entries, err := os.ReadDir(filepath.Join(dir, filepath.FromSlash(rel)))
		if err != nil {
			return err
		}
		for _, e := range entries {
			name := e.Name()
			child := name
			if rel != "" {
				child = rel + "/" + name
			}
			if e.IsDir() {
				if strings.HasPrefix(name, ".") || name == "thumbnails" {
					src.SkippedTrees = append(src.SkippedTrees, child)
					continue
				}
				if err := walk(child); err != nil {
					return err
				}
				continue
			}
			if !e.Type().IsRegular() || strings.HasPrefix(name, ".") || !strings.HasSuffix(name, ".md") {
				src.NonMarkdown++
				continue
			}
			content, err := os.ReadFile(filepath.Join(dir, filepath.FromSlash(child)))
			if err != nil {
				return err
			}
			src.Files = append(src.Files, Entry{RawPath: child, Content: content})
		}
		return nil
	}
	if err := walk(""); err != nil {
		return Source{}, err
	}
	sort.Strings(src.SkippedTrees)
	return src, nil
}

// Plan scans dir and builds the report against the notes already in the vault.
func Plan(dir string, existing []Existing) (Report, error) {
	src, err := Scan(dir)
	if err != nil {
		return Report{}, err
	}
	return Build(src, existing), nil
}

// Build is the pure core of Plan: it maps paths, finds collisions, identical notes and invalid entries,
// then counts unresolved links and dataview blocks across the notes it would import.
func Build(src Source, existing []Existing) Report {
	rep := Report{
		From:         src.From,
		Found:        len(src.Files),
		SkippedTrees: src.SkippedTrees,
		NonMarkdown:  src.NonMarkdown,
	}
	existingFold := make(map[string]Existing, len(existing))
	targets := make([]vault.FileTarget, 0, len(existing)+len(src.Files))
	for _, ex := range existing {
		existingFold[vault.Fold(ex.Path)] = ex
		targets = append(targets, vault.FileTarget{Path: ex.Path, Kind: sync.FileNote, Aliases: ex.Aliases})
	}

	type planned struct {
		path   string
		parsed vault.Parsed
		blocks int
	}
	var plannedNotes []planned
	sourceFold := make(map[string]string, len(src.Files))
	files := append([]Entry(nil), src.Files...)
	sort.Slice(files, func(i, j int) bool { return files[i].RawPath < files[j].RawPath })
	for _, f := range files {
		p, reason := MapPath(f.RawPath)
		if reason != "" {
			rep.Invalid = append(rep.Invalid, Invalid{Path: f.RawPath, Reason: reason})
			continue
		}
		if p != f.RawPath {
			rep.Renamed = append(rep.Renamed, Rename{From: f.RawPath, To: p})
		}
		if len(f.Content) > sync.MaxNoteBytes {
			rep.Invalid = append(rep.Invalid, Invalid{Path: p, Reason: "note_too_large"})
			continue
		}
		fold := vault.Fold(p)
		if prior, ok := sourceFold[fold]; ok {
			rep.Collisions = append(rep.Collisions, Collision{Path: p, Other: prior, Reason: "case_fold"})
			continue
		}
		sourceFold[fold] = p
		if ex, ok := existingFold[fold]; ok {
			if ex.Path != p || ex.Hash != sync.Hash(string(f.Content)) {
				reason := "exists"
				if ex.Path != p {
					reason = "case_fold"
				}
				rep.Collisions = append(rep.Collisions, Collision{Path: p, Other: ex.Path, Reason: reason})
				continue
			}
			rep.Identical = append(rep.Identical, p)
		} else {
			rep.Notes = append(rep.Notes, Note{Path: p, Content: f.Content})
		}
		parsed := vault.Parse(string(f.Content))
		targets = append(targets, vault.FileTarget{Path: p, Kind: sync.FileNote, Aliases: parsed.Aliases})
		plannedNotes = append(plannedNotes, planned{
			path:   p,
			parsed: parsed,
			blocks: countDataviewBlocks(string(f.Content)),
		})
	}
	sort.Slice(rep.Notes, func(i, j int) bool { return rep.Notes[i].Path < rep.Notes[j].Path })
	sort.Strings(rep.Identical)
	sort.Slice(rep.Renamed, func(i, j int) bool { return rep.Renamed[i].To < rep.Renamed[j].To })

	resolver := vault.NewLinkResolver(targets)
	for _, n := range plannedNotes {
		for _, l := range n.parsed.Links {
			if resolver.Resolve(n.path, l.DstRaw) != "" {
				continue
			}
			if looksAttachment(l.DstRaw) {
				rep.UnresolvedAttachments++
			} else {
				rep.UnresolvedNotes++
			}
		}
		if n.blocks > 0 {
			rep.DataviewBlocks += n.blocks
			rep.DataviewNotes++
		}
	}
	return rep
}

// looksAttachment reports whether a raw link target names a file with an extension other than .md;
// those arrive with the attachments pass (S3c), so they count apart from missing notes.
func looksAttachment(dst string) bool {
	ext := path.Ext(dst)
	return ext != "" && !strings.EqualFold(ext, ".md")
}

// countDataviewBlocks counts fenced `dataview` and `dataviewjs` blocks in a note; the importer leaves
// them as fences and only reports how many there are.
func countDataviewBlocks(content string) int {
	lines := strings.Split(content, "\n")
	var fenceChar byte
	fenceLen := 0
	blocks := 0
	for _, line := range lines {
		trimmed := strings.TrimLeft(line, " ")
		if len(line)-len(trimmed) > 3 {
			continue
		}
		if fenceChar == 0 {
			ch, n, ok := openingFence(trimmed)
			if !ok {
				continue
			}
			fenceChar, fenceLen = ch, n
			fields := strings.Fields(strings.ToLower(trimmed[n:]))
			if len(fields) > 0 && (fields[0] == "dataview" || fields[0] == "dataviewjs") {
				blocks++
			}
			continue
		}
		if closesFence(trimmed, fenceChar, fenceLen) {
			fenceChar, fenceLen = 0, 0
		}
	}
	return blocks
}

func openingFence(trimmed string) (byte, int, bool) {
	if len(trimmed) < 3 || (trimmed[0] != '`' && trimmed[0] != '~') {
		return 0, 0, false
	}
	ch := trimmed[0]
	n := 0
	for n < len(trimmed) && trimmed[n] == ch {
		n++
	}
	if n < 3 {
		return 0, 0, false
	}
	return ch, n, true
}

func closesFence(trimmed string, ch byte, length int) bool {
	n := 0
	for n < len(trimmed) && trimmed[n] == ch {
		n++
	}
	return n >= length && strings.TrimSpace(trimmed[n:]) == ""
}

// Applier is the single-write path the importer writes through; internal/cli binds it to the sync
// engine's ApplyLocal with the `import` device.
type Applier interface {
	ApplyLocal(ctx context.Context, path string, content []byte) error
}

// Apply writes the planned notes through the applier, in path order. A blocking report writes nothing;
// a write failure stops the run (a later run skips what already landed, D97).
func Apply(ctx context.Context, rep Report, w Applier) error {
	if rep.Blocking() {
		return ErrBlocked
	}
	notes := append([]Note(nil), rep.Notes...)
	sort.Slice(notes, func(i, j int) bool { return notes[i].Path < notes[j].Path })
	for _, n := range notes {
		if err := w.ApplyLocal(ctx, n.Path, n.Content); err != nil {
			return fmt.Errorf("import %s: %w", n.Path, err)
		}
	}
	return nil
}
