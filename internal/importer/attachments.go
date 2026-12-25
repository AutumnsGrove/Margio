// Attachments pass (S3c, D101): the pure walk-and-plan over a folder's non-markdown files, mirroring
// each supported file's vault path the way the notes were mapped, with the bytes written through the
// content-addressed blob store and registered through the sync engine's own log attributed to `import`.
package importer

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"github.com/AutumnsGrove/ink/internal/sync"
	"github.com/AutumnsGrove/ink/internal/vault"
)

// ErrAttachmentBlocked is returned by ApplyAttachments when the plan holds a collision; nothing is
// written.
var ErrAttachmentBlocked = errors.New("importer: collisions block the import")

// Attachment is one supported attachment to import: its source path relative to From, the mirrored
// vault path it lands at (NFC), and the bytes' media type, size and sha256.
type Attachment struct {
	RawPath   string
	Path      string
	MediaType string
	Size      int64
	Hash      string
}

// SourceAttachment is one non-markdown regular file found by ScanAttachments. MediaType is empty for an
// extension the vault does not accept.
type SourceAttachment struct {
	RawPath   string
	Size      int64
	Hash      string
	MediaType string
}

// AttachmentSource is what ScanAttachments found: every non-markdown regular file, the hidden trees
// and `thumbnails/` skipped whole, and how many dot files and non-regular files were left alone.
type AttachmentSource struct {
	From         string
	Files        []SourceAttachment
	SkippedTrees []string
	Skipped      int
}

// UnsupportedType tallies files whose extension is not an accepted media type.
type UnsupportedType struct {
	Ext   string
	Count int
	Bytes int64
}

// OverLimit is a file the vault's blob cap refuses; it is reported by path and type, never imported.
type OverLimit struct {
	Path      string
	MediaType string
	Size      int64
}

// ExistingFile is one live vault file (note or attachment) the attachments plan checks collisions and
// idempotence against.
type ExistingFile struct {
	Path string
	Kind string
	Hash string
}

// AttachmentReport is the attachments dry-run answer.
type AttachmentReport struct {
	From         string
	Found        int
	Bytes        int64
	ToImport     []Attachment
	Identical    []string
	OverLimit    []OverLimit
	Unsupported  []UnsupportedType
	Collisions   []Collision
	Invalid      []Invalid
	Renamed      []Rename
	SkippedTrees []string
	Skipped      int
}

// Blocking reports whether collisions make an apply unsafe. Over-limit, unsupported and invalid files
// are reported and skipped, not blocking.
func (r AttachmentReport) Blocking() bool { return len(r.Collisions) > 0 }

// AttachmentMediaType maps a source name's extension to the media type the vault accepts (D101).
func AttachmentMediaType(raw string) string {
	switch strings.ToLower(filepath.Ext(raw)) {
	case ".png":
		return "image/png"
	case ".jpg", ".jpeg":
		return "image/jpeg"
	case ".gif":
		return "image/gif"
	case ".webp":
		return "image/webp"
	case ".m4a":
		return "audio/mp4"
	}
	return ""
}

// MapAttachmentPath turns a source relative path into its mirrored vault path (NFC, D62) or names its
// problem. Unlike notes, any extension is allowed; the media type is checked separately.
func MapAttachmentPath(raw string) (string, string) {
	p := vault.Normalize(raw)
	if problem := vault.PathProblem(p, false); problem != "" {
		return p, problem
	}
	return p, ""
}

func hashFile(path string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer func() { _ = f.Close() }()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

// ScanAttachments walks the source folder with the notes scan's skip rules: any dot-prefixed directory
// and `thumbnails/` are skipped whole and named; markdown files are not attachments; dot-prefixed files,
// symlinks and other non-regular files are left alone and counted. Supported types are hashed so the
// plan can tell an identical attachment from a changed one.
func ScanAttachments(dir string) (AttachmentSource, error) {
	info, err := os.Stat(dir)
	if err != nil {
		return AttachmentSource{}, err
	}
	if !info.IsDir() {
		return AttachmentSource{}, fmt.Errorf("importer: %s is not a directory", dir)
	}
	src := AttachmentSource{From: dir}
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
			if strings.HasPrefix(name, ".") || !e.Type().IsRegular() {
				src.Skipped++
				continue
			}
			if strings.HasSuffix(name, ".md") {
				continue
			}
			finfo, err := e.Info()
			if err != nil {
				return err
			}
			sa := SourceAttachment{RawPath: child, Size: finfo.Size(), MediaType: AttachmentMediaType(child)}
			if sa.MediaType != "" {
				hash, err := hashFile(filepath.Join(dir, filepath.FromSlash(child)))
				if err != nil {
					return err
				}
				sa.Hash = hash
			}
			src.Files = append(src.Files, sa)
		}
		return nil
	}
	if err := walk(""); err != nil {
		return AttachmentSource{}, err
	}
	sort.Strings(src.SkippedTrees)
	sort.Slice(src.Files, func(i, j int) bool { return src.Files[i].RawPath < src.Files[j].RawPath })
	return src, nil
}

// PlanAttachments scans dir and builds the attachments report against the vault's live files.
func PlanAttachments(dir string, existing []ExistingFile) (AttachmentReport, error) {
	src, err := ScanAttachments(dir)
	if err != nil {
		return AttachmentReport{}, err
	}
	return BuildAttachments(src, existing), nil
}

// BuildAttachments is the pure core of PlanAttachments: it maps paths, partitions unsupported,
// over-limit and invalid files, finds collisions and identical attachments, and reports what it saw.
func BuildAttachments(src AttachmentSource, existing []ExistingFile) AttachmentReport {
	rep := AttachmentReport{
		From:         src.From,
		Found:        len(src.Files),
		SkippedTrees: src.SkippedTrees,
		Skipped:      src.Skipped,
	}
	existingFold := make(map[string]ExistingFile, len(existing))
	for _, ex := range existing {
		existingFold[vault.Fold(ex.Path)] = ex
	}
	unsupported := map[string]*UnsupportedType{}
	sourceFold := make(map[string]string, len(src.Files))
	files := append([]SourceAttachment(nil), src.Files...)
	sort.Slice(files, func(i, j int) bool { return files[i].RawPath < files[j].RawPath })
	for _, f := range files {
		if f.MediaType == "" {
			ext := strings.ToLower(filepath.Ext(f.RawPath))
			if ext == "" {
				ext = "(none)"
			}
			tally := unsupported[ext]
			if tally == nil {
				tally = &UnsupportedType{Ext: ext}
				unsupported[ext] = tally
			}
			tally.Count++
			tally.Bytes += f.Size
			continue
		}
		p, reason := MapAttachmentPath(f.RawPath)
		if reason != "" {
			rep.Invalid = append(rep.Invalid, Invalid{Path: f.RawPath, Reason: reason})
			continue
		}
		if p != f.RawPath {
			rep.Renamed = append(rep.Renamed, Rename{From: f.RawPath, To: p})
		}
		if f.Size == 0 {
			rep.Invalid = append(rep.Invalid, Invalid{Path: p, Reason: "empty_blob"})
			continue
		}
		if f.Size > sync.MaxBlobBytes {
			rep.OverLimit = append(rep.OverLimit, OverLimit{Path: p, MediaType: f.MediaType, Size: f.Size})
			continue
		}
		fold := vault.Fold(p)
		if prior, ok := sourceFold[fold]; ok {
			rep.Collisions = append(rep.Collisions, Collision{Path: p, Other: prior, Reason: "case_fold"})
			continue
		}
		sourceFold[fold] = p
		if ex, ok := existingFold[fold]; ok {
			if ex.Path != p {
				rep.Collisions = append(rep.Collisions, Collision{Path: p, Other: ex.Path, Reason: "case_fold"})
				continue
			}
			if ex.Kind == sync.FileAttachment && ex.Hash == f.Hash {
				rep.Identical = append(rep.Identical, p)
				continue
			}
			rep.Collisions = append(rep.Collisions, Collision{Path: p, Other: ex.Path, Reason: "exists"})
			continue
		}
		rep.ToImport = append(rep.ToImport, Attachment{
			RawPath: f.RawPath, Path: p, MediaType: f.MediaType, Size: f.Size, Hash: f.Hash,
		})
		rep.Bytes += f.Size
	}
	sort.Slice(rep.ToImport, func(i, j int) bool { return rep.ToImport[i].Path < rep.ToImport[j].Path })
	sort.Strings(rep.Identical)
	sort.Slice(rep.OverLimit, func(i, j int) bool { return rep.OverLimit[i].Path < rep.OverLimit[j].Path })
	sort.Slice(rep.Renamed, func(i, j int) bool { return rep.Renamed[i].To < rep.Renamed[j].To })
	sort.Slice(rep.Collisions, func(i, j int) bool { return rep.Collisions[i].Path < rep.Collisions[j].Path })
	sort.Slice(rep.Invalid, func(i, j int) bool { return rep.Invalid[i].Path < rep.Invalid[j].Path })
	for _, tally := range unsupported {
		rep.Unsupported = append(rep.Unsupported, *tally)
	}
	sort.Slice(rep.Unsupported, func(i, j int) bool { return rep.Unsupported[i].Ext < rep.Unsupported[j].Ext })
	return rep
}

// AttachmentApplier is the write path for attachment bytes: store them content-addressed, then register
// the vault path through the log. internal/cli binds it to the blob store and the sync engine's local
// blob apply with the `import` device.
type AttachmentApplier interface {
	ApplyAttachment(ctx context.Context, path, mediaType, hash string, size int64, data []byte) error
}

// ApplyAttachments writes the planned attachments in path order, verifying each file still holds the
// bytes the plan hashed. A blocking report writes nothing; a write failure stops the run (a later run
// skips what already landed, D97).
func ApplyAttachments(ctx context.Context, rep AttachmentReport, w AttachmentApplier) error {
	if rep.Blocking() {
		return ErrAttachmentBlocked
	}
	items := append([]Attachment(nil), rep.ToImport...)
	sort.Slice(items, func(i, j int) bool { return items[i].Path < items[j].Path })
	for _, a := range items {
		data, err := os.ReadFile(filepath.Join(rep.From, filepath.FromSlash(a.RawPath)))
		if err != nil {
			return fmt.Errorf("import %s: %w", a.Path, err)
		}
		if got := sync.Hash(string(data)); got != a.Hash {
			return fmt.Errorf("import %s: source changed since the plan (sha256 %s, want %s)", a.Path, got, a.Hash)
		}
		if err := w.ApplyAttachment(ctx, a.Path, a.MediaType, a.Hash, a.Size, data); err != nil {
			return fmt.Errorf("import %s: %w", a.Path, err)
		}
	}
	return nil
}
