// Package cli is the ink command line: argument parsing and exit codes, so cmd/ink/main.go stays a
// thin wrapper and every branch here is testable without a process.
package cli

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/AutumnsGrove/ink/internal/config"
	"github.com/AutumnsGrove/ink/internal/importer"
	"github.com/AutumnsGrove/ink/internal/server"
	"github.com/AutumnsGrove/ink/internal/store"
	"github.com/AutumnsGrove/ink/internal/sync"
	"github.com/AutumnsGrove/ink/internal/vault"
	"github.com/AutumnsGrove/ink/internal/version"
	"github.com/AutumnsGrove/ink/internal/webui"
)

// DefaultAddr is loopback only on purpose: tailscale serve is the only way in (docs/STANDARDS.md).
const DefaultAddr = config.DefaultAddr

// Run executes the command named by args and returns the process exit code.
func Run(ctx context.Context, args []string, stdout, stderr io.Writer) int {
	if len(args) == 0 {
		usage(stderr)
		return 2
	}

	switch args[0] {
	case "serve":
		return runServe(ctx, args[1:], stderr)
	case "healthcheck":
		return runHealthcheck(ctx, args[1:], stdout, stderr)
	case "snapshot":
		return runSnapshot(ctx, args[1:], stdout, stderr)
	case "doctor":
		return runDoctor(ctx, args[1:], stdout, stderr)
	case "reindex":
		return runReindex(ctx, args[1:], stdout, stderr)
	case "import":
		return runImport(ctx, args[1:], stdout, stderr)
	case "embed":
		return runEmbed(ctx, args[1:], stdout, stderr)
	case "version", "--version", "-version":
		fmt.Fprintln(stdout, version.Version)
		return 0
	case "help", "--help", "-help", "-h":
		usage(stdout)
		return 0
	default:
		fmt.Fprintf(stderr, "ink: unknown command %q\n", args[0])
		usage(stderr)
		return 2
	}
}

func usage(w io.Writer) {
	fmt.Fprint(w, `ink - a markdown notebook with only the good parts

Usage:
  ink serve [-addr 127.0.0.1:8902]   run the server
  ink healthcheck [-addr host:port]  ask the local /healthz whether it is up
  ink snapshot [-data DIR] [-out PATH] snapshot the database with VACUUM INTO (no-op before one exists)
  ink doctor [-data DIR] [-env FILE] check binding, data dir, .env, database and backup heartbeat
  ink reindex [-data DIR]            rebuild the index and heads from the vault directory
  ink import -from DIR [-data DIR] [-apply]  dry-run a markdown folder import (add -apply to write)
  ink embed [-data DIR] [-env FILE] [-apply]  dry-run the meaning index (add -apply to embed note chunks)
  ink version                        print the build string
  ink help                           show this text
`)
}

// importWriter binds the importer to the sync engine's own local-write path, attributed to "import" so
// every note gets one create version and one log row, and a rerun of identical bytes is a no-op (D97).
type importWriter struct{ eng *sync.Engine }

func (w importWriter) ApplyLocal(ctx context.Context, p string, content []byte) error {
	return w.eng.ApplyLocal(ctx, sync.DeviceImport, p, content, true)
}

// runImport is `ink import`: a dry run of a source folder unless -apply is passed — notes (S3b, D97)
// or attachments (S3c, D101).
func runImport(ctx context.Context, args []string, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet("import", flag.ContinueOnError)
	fs.SetOutput(stderr)
	dataDir := fs.String("data", dataDirFromEnv(), "data directory (default from INK_DATA_DIR or ./data)")
	from := fs.String("from", "", "folder to import from")
	mode := fs.String("mode", "notes", "what to import: notes or attachments")
	apply := fs.Bool("apply", false, "write the import; without it this is a dry run")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	if *from == "" {
		fmt.Fprintln(stderr, "ink: import: -from DIR is required")
		return 2
	}
	switch *mode {
	case "notes":
		return runNotesImport(ctx, *from, *dataDir, *apply, stdout, stderr)
	case "attachments":
		return runAttachmentsImport(ctx, *from, *dataDir, *apply, stdout, stderr)
	default:
		fmt.Fprintf(stderr, "ink: import: mode %q is not available (notes or attachments)\n", *mode)
		return 2
	}
}

// runNotesImport is the markdown pass: the plan reads the vault directory (the truth), never the store,
// so a dry run opens nothing (D97).
func runNotesImport(ctx context.Context, from, dataDir string, apply bool, stdout, stderr io.Writer) int {
	existing, existErr := importer.ExistingFromVault(store.VaultDir(dataDir))
	if existErr != nil {
		fmt.Fprintf(stderr, "ink: import: %v\n", existErr)
		return 1
	}
	rep, err := importer.Plan(from, existing)
	if err != nil {
		fmt.Fprintf(stderr, "ink: import: %v\n", err)
		return 1
	}
	printImportReport(stdout, rep, apply)

	if !apply {
		return 0
	}
	if rep.Blocking() {
		fmt.Fprintln(stdout, "import: blocked: collisions above; nothing was written")
		return 1
	}
	st, err := store.Open(ctx, dataDir)
	if err != nil {
		fmt.Fprintf(stderr, "ink: import: %v\n", err)
		return 1
	}
	defer func() { _ = st.Close() }()
	eng := sync.New(st)
	applyErr := importer.Apply(ctx, rep, importWriter{eng: eng})
	if applyErr != nil {
		fmt.Fprintf(stderr, "ink: import: %v\n", applyErr)
		return 1
	}
	fmt.Fprintf(stdout, "import: wrote %d notes\n", len(rep.Notes))
	return 0
}

// attachmentWriter binds the attachments pass to the blob store and the sync engine's own local blob
// apply, attributed to "import" (D101). Bytes go in by content hash (idempotent, deduping identical
// files), then the vault path is registered through the log, so a rerun writes nothing.
type attachmentWriter struct {
	st  *store.Store
	eng *sync.Engine
}

func (w attachmentWriter) ApplyAttachment(ctx context.Context, path, mediaType, hash string, size int64, data []byte) error {
	blob, err := w.st.PutBlob(ctx, mediaType, data)
	if err != nil {
		return err
	}
	if blob.Hash != hash {
		return fmt.Errorf("blob hash %s, planned %s", blob.Hash, hash)
	}
	return w.eng.ApplyLocalBlob(ctx, sync.DeviceImport, path, blob.Hash, blob.Size, blob.MediaType)
}

// runAttachmentsImport is the attachments pass (S3c, D101): the dry run reads the live file index
// read-only and writes nothing; -apply stores the bytes by hash and registers each path through the log.
func runAttachmentsImport(ctx context.Context, from, dataDir string, apply bool, stdout, stderr io.Writer) int {
	live, err := store.LiveFilesReadOnly(ctx, dataDir)
	if err != nil {
		fmt.Fprintf(stderr, "ink: import: %v\n", err)
		return 1
	}
	existing := make([]importer.ExistingFile, 0, len(live))
	for _, f := range live {
		existing = append(existing, importer.ExistingFile{Path: f.Path, Kind: f.Kind, Hash: f.Hash})
	}
	rep, err := importer.PlanAttachments(from, existing)
	if err != nil {
		fmt.Fprintf(stderr, "ink: import: %v\n", err)
		return 1
	}
	printAttachmentReport(stdout, rep, apply)
	if !apply {
		return 0
	}
	if rep.Blocking() {
		fmt.Fprintln(stdout, "import: blocked: collisions above; nothing was written")
		return 1
	}
	st, err := store.Open(ctx, dataDir)
	if err != nil {
		fmt.Fprintf(stderr, "ink: import: %v\n", err)
		return 1
	}
	defer func() { _ = st.Close() }()
	eng := sync.New(st)
	if applyErr := importer.ApplyAttachments(ctx, rep, attachmentWriter{st: st, eng: eng}); applyErr != nil {
		fmt.Fprintf(stderr, "ink: import: %v\n", applyErr)
		return 1
	}
	fmt.Fprintf(stdout, "import: wrote %d attachments (%s)\n", len(rep.ToImport), humanBytes(rep.Bytes))
	return 0
}

func humanBytes(n int64) string {
	switch {
	case n >= 1<<20:
		return fmt.Sprintf("%.1f MiB", float64(n)/(1<<20))
	case n >= 1<<10:
		return fmt.Sprintf("%.1f KiB", float64(n)/(1<<10))
	default:
		return fmt.Sprintf("%d B", n)
	}
}

// printAttachmentReport is the attachments dry-run answer: counts and bytes by type, what stays behind
// (over the cap or unsupported) named by type, and the usual collision and rename lists.
func printAttachmentReport(w io.Writer, rep importer.AttachmentReport, apply bool) {
	kind := "dry run"
	if apply {
		kind = "apply"
	}
	fmt.Fprintf(w, "import attachments (%s) of %s\n", kind, rep.From)
	fmt.Fprintf(w, "  non-markdown files found: %d\n", rep.Found)
	fmt.Fprintf(w, "  to import: %d (%s)\n", len(rep.ToImport), humanBytes(rep.Bytes))
	type tally struct {
		count int
		bytes int64
	}
	byType := map[string]*tally{}
	for _, a := range rep.ToImport {
		t := byType[a.MediaType]
		if t == nil {
			t = &tally{}
			byType[a.MediaType] = t
		}
		t.count++
		t.bytes += a.Size
	}
	types := make([]string, 0, len(byType))
	for m := range byType {
		types = append(types, m)
	}
	sort.Strings(types)
	for _, m := range types {
		t := byType[m]
		fmt.Fprintf(w, "    %s: %d (%s)\n", m, t.count, humanBytes(t.bytes))
	}
	fmt.Fprintf(w, "  already identical: %d\n", len(rep.Identical))
	fmt.Fprintf(w, "  over the %s limit: %d\n", humanBytes(sync.MaxBlobBytes), len(rep.OverLimit))
	for _, o := range rep.OverLimit {
		fmt.Fprintf(w, "    %s (%s, %s)\n", o.Path, o.MediaType, humanBytes(o.Size))
	}
	fmt.Fprintf(w, "  unsupported, left behind: %d\n", len(rep.Unsupported))
	for _, u := range rep.Unsupported {
		fmt.Fprintf(w, "    %s: %d (%s)\n", u.Ext, u.Count, humanBytes(u.Bytes))
	}
	fmt.Fprintf(w, "  collisions: %d\n", len(rep.Collisions))
	for _, c := range rep.Collisions {
		fmt.Fprintf(w, "    %s (%s with %s)\n", c.Path, c.Reason, c.Other)
	}
	fmt.Fprintf(w, "  invalid: %d\n", len(rep.Invalid))
	for _, inv := range rep.Invalid {
		fmt.Fprintf(w, "    %s (%s)\n", inv.Path, inv.Reason)
	}
	if len(rep.Renamed) > 0 {
		fmt.Fprintf(w, "  renamed to NFC: %d\n", len(rep.Renamed))
		for _, r := range rep.Renamed {
			fmt.Fprintf(w, "    %s -> %s\n", r.From, r.To)
		}
	}
	if len(rep.SkippedTrees) > 0 {
		fmt.Fprintf(w, "  skipped trees: %s\n", strings.Join(rep.SkippedTrees, ", "))
	}
	if rep.Skipped > 0 {
		fmt.Fprintf(w, "  dot files and non-regular files skipped: %d\n", rep.Skipped)
	}
}

func printImportReport(w io.Writer, rep importer.Report, apply bool) {
	kind := "dry run"
	if apply {
		kind = "apply"
	}
	fmt.Fprintf(w, "import (%s) of %s\n", kind, rep.From)
	fmt.Fprintf(w, "  found %d markdown files\n", rep.Found)
	fmt.Fprintf(w, "  to import: %d\n", len(rep.Notes))
	fmt.Fprintf(w, "  already identical: %d\n", len(rep.Identical))
	fmt.Fprintf(w, "  collisions: %d\n", len(rep.Collisions))
	for _, c := range rep.Collisions {
		fmt.Fprintf(w, "    %s (%s with %s)\n", c.Path, c.Reason, c.Other)
	}
	fmt.Fprintf(w, "  invalid: %d\n", len(rep.Invalid))
	for _, inv := range rep.Invalid {
		fmt.Fprintf(w, "    %s (%s)\n", inv.Path, inv.Reason)
	}
	if len(rep.Renamed) > 0 {
		fmt.Fprintf(w, "  renamed to NFC: %d\n", len(rep.Renamed))
		for _, r := range rep.Renamed {
			fmt.Fprintf(w, "    %s -> %s\n", r.From, r.To)
		}
	}
	if len(rep.SkippedTrees) > 0 {
		fmt.Fprintf(w, "  skipped trees: %s\n", strings.Join(rep.SkippedTrees, ", "))
	}
	if rep.NonMarkdown > 0 {
		fmt.Fprintf(w, "  non-markdown files left alone: %d\n", rep.NonMarkdown)
	}
	fmt.Fprintf(w, "  unresolved links: %d notes, %d attachments\n",
		rep.UnresolvedNotes, rep.UnresolvedAttachments)
	fmt.Fprintf(w, "  dataview blocks: %d in %d notes (left as fences)\n",
		rep.DataviewBlocks, rep.DataviewNotes)
}

func runServe(ctx context.Context, args []string, stderr io.Writer) int {
	fs := flag.NewFlagSet("serve", flag.ContinueOnError)
	fs.SetOutput(stderr)
	addr := fs.String("addr", "", "loopback address to listen on (default from INK_ADDR)")
	if err := fs.Parse(args); err != nil {
		return 2
	}

	cfg, err := config.Load(os.Getenv)
	if err != nil {
		fmt.Fprintf(stderr, "ink: serve: %v\n", err)
		return 1
	}
	if *addr != "" {
		cfg.Addr = *addr
	}

	log := slog.New(slog.NewTextHandler(stderr, nil))
	st, err := store.Open(ctx, cfg.DataDir)
	if err != nil {
		fmt.Fprintf(stderr, "ink: serve: %v\n", err)
		return 1
	}
	defer func() { _ = st.Close() }()
	eng := sync.New(st)

	watchCtx, stopWatch := context.WithCancel(ctx)
	defer stopWatch()
	watcher, watchErr := vault.NewWatcher(st.VaultDir(), func(rel string) {
		if recErr := st.ReconcilePath(watchCtx, eng, rel); recErr != nil {
			// Never log the path (a path is a title): the reason class only.
			log.Warn("vault change not applied", "reason", errReason(recErr))
		}
	})
	if watchErr != nil {
		fmt.Fprintf(stderr, "ink: serve: watch vault: %v\n", watchErr)
		return 1
	}
	defer func() { _ = watcher.Close() }()
	go func() {
		if runErr := watcher.Run(watchCtx); runErr != nil && watchCtx.Err() == nil {
			log.Warn("vault watcher stopped", "reason", errReason(runErr))
		}
	}()

	srv := server.New(version.Version, log, webui.Dist(), cfg, server.WithData(st, eng))
	if err := srv.Run(ctx, cfg.Addr); err != nil {
		fmt.Fprintf(stderr, "ink: serve: %v\n", err)
		return 1
	}
	return 0
}

// errReason is the log-safe class of an error: a short token, never a path, a note or SQL.
func errReason(err error) string {
	switch {
	case errors.Is(err, store.ErrCollision):
		return "collision"
	case errors.Is(err, sync.ErrInvalid):
		return "invalid path"
	case errors.Is(err, sync.ErrNotFound):
		return "not found"
	default:
		return "io"
	}
}

// healthcheck asks the loopback /healthz. It is the binary's own HEALTHCHECK in the distroless image, where
// there is no curl or shell.
func runHealthcheck(ctx context.Context, args []string, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet("healthcheck", flag.ContinueOnError)
	fs.SetOutput(stderr)
	defaultAddr := strings.TrimSpace(os.Getenv("INK_ADDR"))
	if defaultAddr == "" {
		defaultAddr = DefaultAddr
	}
	addr := fs.String("addr", defaultAddr, "listen address to probe on loopback")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	ver, err := checkHealth(ctx, *addr)
	if err != nil {
		fmt.Fprintf(stderr, "ink: healthcheck: %v\n", err)
		return 1
	}
	fmt.Fprintf(stdout, "ok %s\n", ver)
	return 0
}

func checkHealth(ctx context.Context, addr string) (string, error) {
	target, err := loopbackHealthURL(addr)
	if err != nil {
		return "", err
	}
	reqCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, target, nil) // #nosec G704 -- target is a validated loopback URL
	if err != nil {
		return "", err
	}
	client := &http.Client{Timeout: 3 * time.Second}
	resp, err := client.Do(req) // #nosec G704 -- target is a validated loopback URL
	if err != nil {
		return "", err
	}
	defer func() { _ = resp.Body.Close() }()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 1<<10))
	if err != nil {
		return "", err
	}
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("GET %s: status %d", target, resp.StatusCode)
	}
	var got map[string]any
	if err := json.Unmarshal(body, &got); err != nil {
		return "", errors.New("healthz body is not JSON")
	}
	if len(got) != 2 {
		return "", fmt.Errorf("healthz has %d fields, want 2", len(got))
	}
	status, _ := got["status"].(string)
	ver, _ := got["version"].(string)
	if status != "ok" || ver == "" {
		return "", errors.New("healthz did not report status ok with a version")
	}
	return ver, nil
}

// loopbackHealthURL turns a listen address into the local URL to probe. Wildcard binds and an empty host
// become 127.0.0.1; any non-loopback host is refused so the probe cannot be pointed at another machine.
func loopbackHealthURL(addr string) (string, error) {
	host, port, err := net.SplitHostPort(addr)
	if err != nil {
		return "", fmt.Errorf("bad address %q: %w", addr, err)
	}
	host = strings.TrimSpace(host)
	switch host {
	case "", "0.0.0.0", "::", "localhost", "127.0.0.1", "::1":
		if host == "" || host == "0.0.0.0" || host == "::" {
			host = "127.0.0.1"
		}
	default:
		return "", fmt.Errorf("address %q is not loopback", addr)
	}
	return "http://" + net.JoinHostPort(host, port) + "/healthz", nil
}

// dataDirFromEnv is the default data directory for the CLI subcommands: INK_DATA_DIR, or ./data.
func dataDirFromEnv() string {
	if v := strings.TrimSpace(os.Getenv("INK_DATA_DIR")); v != "" {
		return v
	}
	return "./data"
}

// runSnapshot writes a consistent database copy with VACUUM INTO to backups/pre-update.db by default,
// the file the update watcher restores on a failed update (docs/UPDATE.md). -out names another file
// inside the data directory (the nightly backup uses backups/nightly.db so the two never collide), and
// the copy is opened again as a database before success is reported. While no database exists it is a
// successful no-op, which is what lets the S9 watcher call it before the data layer has ever run.
func runSnapshot(ctx context.Context, args []string, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet("snapshot", flag.ContinueOnError)
	fs.SetOutput(stderr)
	dataDir := fs.String("data", dataDirFromEnv(), "data directory (default from INK_DATA_DIR or ./data)")
	out := fs.String("out", filepath.Join(store.BackupName, "pre-update.db"), "snapshot path inside the data directory")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	if *out == "" || filepath.IsAbs(*out) || !filepath.IsLocal(*out) {
		fmt.Fprintf(stderr, "ink: snapshot: -out %q must be a relative path inside the data directory\n", *out)
		return 2
	}
	if _, err := os.Stat(store.DBPath(*dataDir)); errors.Is(err, os.ErrNotExist) {
		fmt.Fprintln(stdout, "snapshot: no database yet; nothing to snapshot")
		return 0
	} else if err != nil {
		fmt.Fprintf(stderr, "ink: snapshot: %v\n", err)
		return 1
	}
	st, err := store.Open(ctx, *dataDir)
	if err != nil {
		fmt.Fprintf(stderr, "ink: snapshot: %v\n", err)
		return 1
	}
	defer func() { _ = st.Close() }()
	dest := filepath.Join(*dataDir, *out)
	if err := st.Snapshot(ctx, dest); err != nil {
		fmt.Fprintf(stderr, "ink: snapshot: %v\n", err)
		return 1
	}
	// The copy is a whole database or it is not a backup: open it before reporting success.
	if err := store.Readable(ctx, dest); err != nil {
		fmt.Fprintf(stderr, "ink: snapshot: %s is not readable as a database: %v\n", dest, err)
		return 1
	}
	fmt.Fprintf(stdout, "snapshot: wrote %s\n", dest)
	return 0
}

// runReindex rebuilds the index and heads from the vault directory (docs/BUILD.md §8 S3): every .md file
// on disk is applied as device "reindex" (content identical to the head mints nothing), live notes gone
// from the disk are tombstoned, and every link is re-resolved.
func runReindex(ctx context.Context, args []string, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet("reindex", flag.ContinueOnError)
	fs.SetOutput(stderr)
	dataDir := fs.String("data", dataDirFromEnv(), "data directory (default from INK_DATA_DIR or ./data)")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	st, err := store.Open(ctx, *dataDir)
	if err != nil {
		fmt.Fprintf(stderr, "ink: reindex: %v\n", err)
		return 1
	}
	defer func() { _ = st.Close() }()
	res, err := st.Reindex(ctx, sync.New(st))
	if err != nil {
		fmt.Fprintf(stderr, "ink: reindex: %v\n", err)
		return 1
	}
	fmt.Fprintf(stdout, "reindex: %d files, %d tombstoned, %d versions minted\n",
		res.Files, res.Tombstoned, res.Versions)
	return 0
}
