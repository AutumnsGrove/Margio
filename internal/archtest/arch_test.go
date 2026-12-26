// Package archtest enforces Inky Letters' own structural rules with normal go tests. Rules live in
// docs/BUILD.md §2 and docs/STANDARDS.md; this is the mechanical half.
package archtest

import (
	"context"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

const module = "github.com/AutumnsGrove/ink"

type pkg struct {
	ImportPath   string
	Dir          string
	Imports      []string
	TestImports  []string
	XTestImports []string
	GoFiles      []string
}

func repoRoot(t *testing.T) string {
	t.Helper()
	root, err := filepath.Abs(filepath.Join("..", ".."))
	if err != nil {
		t.Fatalf("resolve repo root: %v", err)
	}
	if _, err := os.Stat(filepath.Join(root, "go.mod")); err != nil {
		t.Fatalf("repo root %s has no go.mod: %v", root, err)
	}
	return root
}

func listPackages(t *testing.T) []pkg {
	t.Helper()
	cmd := exec.CommandContext(context.Background(), "go", "list", "-json", "./...")
	cmd.Dir = repoRoot(t)
	out, err := cmd.Output()
	if err != nil {
		t.Fatalf("go list: %v", err)
	}
	var pkgs []pkg
	dec := json.NewDecoder(strings.NewReader(string(out)))
	for dec.More() {
		var p pkg
		if err := dec.Decode(&p); err != nil {
			t.Fatalf("decode go list: %v", err)
		}
		if p.ImportPath == "" || len(p.GoFiles) == 0 {
			continue
		}
		pkgs = append(pkgs, p)
	}
	return pkgs
}

func allImports(p pkg) []string {
	out := make([]string, 0, len(p.Imports)+len(p.TestImports)+len(p.XTestImports))
	out = append(out, p.Imports...)
	out = append(out, p.TestImports...)
	out = append(out, p.XTestImports...)
	return out
}

func TestImportRules(t *testing.T) {
	cmdAllowed := map[string]string{
		module + "/cmd/ink":        module + "/internal/cli",
		module + "/cmd/covercheck": module + "/internal/covercheck",
		module + "/cmd/inkagent":   module + "/internal/agent",
	}
	for _, p := range listPackages(t) {
		if allowed, isCmd := cmdAllowed[p.ImportPath]; isCmd {
			for _, imp := range allImports(p) {
				if strings.HasPrefix(imp, module+"/") && imp != allowed {
					t.Errorf("%s imports %s; a command imports only %s", p.ImportPath, imp, allowed)
				}
			}
		}
		for _, imp := range allImports(p) {
			if imp == module+"/internal/webui" && p.ImportPath != module+"/internal/cli" {
				t.Errorf("%s imports internal/webui; only internal/cli may embed the UI", p.ImportPath)
			}
			if imp == "database/sql" && !strings.HasPrefix(p.ImportPath, module+"/internal/store") {
				t.Errorf("%s imports database/sql; SQL lives only in internal/store", p.ImportPath)
			}
		}
	}
}

// TestVaultIsALeaf pins internal/vault as a leaf: the store imports it for path rules and parsing, so it
// must never import store, sync, server, net/http or SQL back.
func TestVaultIsALeaf(t *testing.T) {
	for _, p := range listPackages(t) {
		if p.ImportPath != module+"/internal/vault" {
			continue
		}
		for _, imp := range allImports(p) {
			if strings.HasPrefix(imp, module+"/") && imp != module+"/internal/vault" {
				t.Errorf("internal/vault imports %s; vault is a leaf package", imp)
			}
			if imp == "net/http" || imp == "database/sql" {
				t.Errorf("internal/vault imports %s; vault is a leaf package", imp)
			}
		}
	}
}

// TestSyncImportsOnlyStdlibAndVault pins the sync core as pure: the standard library, x/text for NFC
// (D62) and internal/vault for the shared path rules. No HTTP, no SQL, no server.
func TestSyncImportsOnlyStdlibAndVault(t *testing.T) {
	for _, p := range listPackages(t) {
		if p.ImportPath != module+"/internal/sync" {
			continue
		}
		for _, imp := range p.Imports {
			first, _, _ := strings.Cut(imp, "/")
			switch {
			case !strings.Contains(first, "."):
				// standard library
			case strings.HasPrefix(imp, "golang.org/x/text"):
			case imp == module+"/internal/vault":
			default:
				t.Errorf("internal/sync imports %s; the sync core takes only stdlib, x/text and internal/vault", imp)
			}
		}
	}
}

var (
	exitRE   = regexp.MustCompile(`\b(os|syscall)\.Exit\(`)
	routeRE  = regexp.MustCompile(`http\.(NewServeMux|HandleFunc|Handle|ListenAndServe)\b`)
	svelteRE = regexp.MustCompile(`(?m)^\s*import\b.*(svelte|\$app|\$lib)`)
)

func walkGo(t *testing.T, root string, fn func(path string, body string)) {
	t.Helper()
	err := filepath.WalkDir(root, func(path string, d os.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			switch d.Name() {
			case ".git", ".claude", "node_modules", "bin", ".svelte-kit", "build", "dist":
				return filepath.SkipDir
			}
			return nil
		}
		if !strings.HasSuffix(path, ".go") {
			return nil
		}
		b, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		fn(path, string(b))
		return nil
	})
	if err != nil {
		t.Fatalf("walk %s: %v", root, err)
	}
}

func TestExitOnlyInCmd(t *testing.T) {
	root := repoRoot(t)
	walkGo(t, root, func(path, body string) {
		rel, _ := filepath.Rel(root, path)
		if strings.HasPrefix(rel, "cmd/") {
			return
		}
		if exitRE.MatchString(body) {
			t.Errorf("%s calls os.Exit/syscall.Exit; only cmd/ink may", rel)
		}
	})
}

func TestWalkGoSkipsClaudeWorktrees(t *testing.T) {
	root := t.TempDir()
	for _, rel := range []string{
		"cmd/ink/main.go",
		"internal/thing/thing.go",
		".claude/worktrees/feat-an-icon-for-ink/cmd/ink/main.go",
	} {
		path := filepath.Join(root, filepath.FromSlash(rel))
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatalf("mkdir: %v", err)
		}
		if err := os.WriteFile(path, []byte("package main\n"), 0o600); err != nil {
			t.Fatalf("write: %v", err)
		}
	}
	seen := map[string]bool{}
	walkGo(t, root, func(path, _ string) {
		rel, _ := filepath.Rel(root, path)
		seen[filepath.ToSlash(rel)] = true
	})
	if !seen["cmd/ink/main.go"] || !seen["internal/thing/thing.go"] {
		t.Errorf("walkGo did not see ordinary Go files: %v", seen)
	}
	if seen[".claude/worktrees/feat-an-icon-for-ink/cmd/ink/main.go"] {
		t.Errorf("walkGo descended into a .claude worktree: %v", seen)
	}
}

func TestRouteHandlingOnlyInServer(t *testing.T) {
	root := repoRoot(t)
	walkGo(t, root, func(path, body string) {
		if strings.HasSuffix(path, "_test.go") {
			return
		}
		rel, _ := filepath.Rel(root, path)
		if strings.HasPrefix(rel, "internal/server/") {
			return
		}
		if routeRE.MatchString(body) {
			t.Errorf("%s handles HTTP routes; route handling lives in internal/server", rel)
		}
	})
}

func TestWebSyncIsDOMFree(t *testing.T) {
	dir := filepath.Join(repoRoot(t), "web", "src", "lib", "sync")
	entries, err := os.ReadDir(dir)
	if err != nil {
		if os.IsNotExist(err) {
			return // arrives with S8a/X1
		}
		t.Fatalf("read %s: %v", dir, err)
	}
	for _, e := range entries {
		if e.IsDir() || !strings.HasSuffix(e.Name(), ".ts") {
			continue
		}
		b, err := os.ReadFile(filepath.Join(dir, e.Name()))
		if err != nil {
			t.Fatalf("read %s: %v", e.Name(), err)
		}
		if svelteRE.Match(b) {
			t.Errorf("web/src/lib/sync/%s imports Svelte/DOM modules; the sync client is plain TS", e.Name())
		}
	}
}

func repoFile(t *testing.T, name string) string {
	t.Helper()
	b, err := os.ReadFile(filepath.Join(repoRoot(t), name))
	if err != nil {
		t.Fatalf("read %s: %v", name, err)
	}
	return string(b)
}

func TestComposeIsHardened(t *testing.T) {
	compose := repoFile(t, "docker-compose.yml")
	for _, want := range []string{
		"read_only: true",
		"cap_drop: [ALL]",
		"no-new-privileges:true",
		"mem_limit: 256m",
		"memswap_limit: 384m",
		"127.0.0.1:${INK_PORT:-8902}:8080",
		"./data:/data",
		"./update-signal:/update-signal",
		"./.env:/run/ink/env:ro",
		"restart: unless-stopped",
		"${INK_UID:-1000}:${INK_GID:-1000}",
		"${INK_IMAGE:",
		"INK_ADDR: 0.0.0.0:8080",
		"INK_OWNER_LOGIN: ${INK_OWNER_LOGIN",
		"INK_ALLOWED_HOSTS: ${INK_ALLOWED_HOSTS",
		"INK_ALLOWED_ORIGINS: ${INK_ALLOWED_ORIGINS",
	} {
		if !strings.Contains(compose, want) {
			t.Errorf("docker-compose.yml missing %q", want)
		}
	}
	for _, line := range strings.Split(compose, "\n") {
		if strings.HasPrefix(strings.TrimSpace(line), "build:") {
			t.Error("docker-compose.yml has a build: key; the potato never builds")
		}
		if strings.Contains(line, "docker.sock") {
			t.Error("docker-compose.yml mounts the Docker socket")
		}
	}
}

func TestDockerfileIsHardened(t *testing.T) {
	dockerfile := repoFile(t, "Dockerfile")
	for _, want := range []string{
		"gcr.io/distroless/static-debian12:nonroot@sha256:",
		"USER nonroot:nonroot",
		"HEALTHCHECK",
		`CMD ["/ink", "healthcheck"]`,
		`ENTRYPOINT ["/ink", "serve"]`,
		"github.com/AutumnsGrove/ink/internal/version.Version",
		"-trimpath",
		"CGO_ENABLED=0",
		"node:26-alpine@sha256:",
		"golang:1.27.5-trixie@sha256:",
		"org.opencontainers.image.title=\"Inky Letters\"",
	} {
		if !strings.Contains(dockerfile, want) {
			t.Errorf("Dockerfile missing %q", want)
		}
	}
	if got := strings.Count(dockerfile, "FROM --platform=$BUILDPLATFORM"); got != 2 {
		t.Errorf("Dockerfile has %d $BUILDPLATFORM stages, want 2 (web and Go)", got)
	}
	if got := strings.Count(dockerfile, "@sha256:"); got < 3 {
		t.Errorf("Dockerfile has %d digest pins, want at least 3 base images pinned", got)
	}
	if strings.Contains(dockerfile, "apt-get") || strings.Contains(dockerfile, "apk add") {
		t.Error("Dockerfile installs system packages at runtime; the image needs none")
	}
}

func TestConfigSurfaceFiles(t *testing.T) {
	env := repoFile(t, ".env.example")
	for _, name := range []string{
		"INK_IMAGE", "INK_UID", "INK_GID", "INK_PORT", "INK_OWNER_LOGIN",
		"INK_ALLOWED_HOSTS", "INK_ALLOWED_ORIGINS",
	} {
		if !strings.Contains(env, name+"=") {
			t.Errorf(".env.example missing %s", name)
		}
	}
	ignore := repoFile(t, ".gitignore")
	for _, want := range []string{".env", "/data/", "/update-signal/", "internal/webui/dist/*"} {
		if !strings.Contains(ignore, want) {
			t.Errorf(".gitignore missing %q", want)
		}
	}
	dockerignore := repoFile(t, ".dockerignore")
	for _, want := range []string{".env", "web/node_modules", "internal/webui/dist"} {
		if !strings.Contains(dockerignore, want) {
			t.Errorf(".dockerignore missing %q", want)
		}
	}
}

func TestScriptsParse(t *testing.T) {
	for _, name := range []string{
		"deploy/install.sh",
		"deploy/watcher/update.sh",
		"deploy/watcher/test.sh",
		"deploy/backup/backup.sh",
		"deploy/backup/test.sh",
		"scripts/guard.sh",
	} {
		cmd := exec.CommandContext(context.Background(), "bash", "-n", filepath.Join(repoRoot(t), name))
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Errorf("bash -n %s: %v\n%s", name, err, out)
		}
	}
	info, err := os.Stat(filepath.Join(repoRoot(t), "deploy/install.sh"))
	if err != nil {
		t.Fatalf("stat deploy/install.sh: %v", err)
	}
	if info.Mode()&0o111 == 0 {
		t.Error("deploy/install.sh is not executable")
	}
}

func TestBackupUnits(t *testing.T) {
	for _, name := range []string{
		"deploy/backup/ink-backup.service",
		"deploy/backup/ink-backup.timer",
	} {
		body := repoFile(t, name)
		if !strings.Contains(body, "Inky Letters") {
			t.Errorf("%s is not an Inky Letters backup unit template", name)
		}
		if name != "deploy/backup/ink-backup.timer" && !strings.Contains(body, "@INSTALL_DIR@") {
			t.Errorf("%s does not use the install dir placeholder", name)
		}
	}
	for _, name := range []string{"deploy/backup/backup.sh", "deploy/backup/test.sh"} {
		info, err := os.Stat(filepath.Join(repoRoot(t), name))
		if err != nil {
			t.Fatalf("stat %s: %v", name, err)
		}
		if info.Mode()&0o111 == 0 {
			t.Errorf("%s is not executable", name)
		}
	}
}

func TestWatcherUnits(t *testing.T) {
	for _, name := range []string{
		"deploy/watcher/ink-update.path",
		"deploy/watcher/ink-update.service",
		"deploy/watcher/ink-update-signal.service",
		"deploy/watcher/ink-tick.service",
		"deploy/watcher/ink-tick.timer",
	} {
		body := repoFile(t, name)
		if !strings.Contains(body, "Inky Letters") {
			t.Errorf("%s is not an Inky Letters watcher unit template", name)
		}
		if name != "deploy/watcher/ink-tick.timer" && !strings.Contains(body, "@INSTALL_DIR@") {
			t.Errorf("%s does not use the install dir placeholder", name)
		}
	}
	update := repoFile(t, "deploy/watcher/ink-update.service")
	for _, want := range []string{"StartLimitIntervalSec=0", "TimeoutStartSec=1200", "User=@USER@"} {
		if !strings.Contains(update, want) {
			t.Errorf("ink-update.service missing %q", want)
		}
	}
	path := repoFile(t, "deploy/watcher/ink-update.path")
	if !strings.Contains(path, "PathChanged=@INSTALL_DIR@/update-signal/requested") {
		t.Error("ink-update.path does not watch update-signal/requested with PathChanged")
	}
	if !strings.Contains(path, "Unit=ink-update-signal.service") {
		t.Error("ink-update.path must trigger ink-update-signal.service, not the bare update service")
	}
	if strings.Contains(path, "PathExists=") {
		t.Error("ink-update.path uses PathExists=; a held lock and a left-behind signal would loop systemd")
	}
	signalUnit := repoFile(t, "deploy/watcher/ink-update-signal.service")
	if !strings.Contains(signalUnit, "ExecStart=@INSTALL_DIR@/deploy/watcher/update.sh --signals") {
		t.Error("ink-update-signal.service must run update.sh --signals")
	}
	updateScript := repoFile(t, "deploy/watcher/update.sh")
	if !strings.Contains(updateScript, `if { [ "$MODE" = "tick" ] || [ "$MODE" = "signal" ]; }`) {
		t.Error("update.sh must treat --signals as a no-op when no signal file is present")
	}
	if !strings.Contains(updateScript, "--signals) MODE=\"signal\"") {
		t.Error("update.sh does not parse --signals")
	}
}

func TestPublishWorkflowShape(t *testing.T) {
	body := repoFile(t, ".github/workflows/docker-publish.yml")
	for _, want := range []string{
		"ghcr.io/autumnsgrove/ink:",
		"ghcr.io/autumnsgrove/ink@${{",
		"platforms: linux/amd64,linux/arm64",
		"sbom: true",
		"provenance: mode=max",
		"aquasecurity/trivy-action@",
		"TRIVY_PLATFORM: linux/arm64",
		"Point latest at the scanned image",
		"git rev-list --count HEAD",
		"workflow_run:",
		"github.event.workflow_run.conclusion == 'success'",
		"github.event.workflow_run.event == 'push'",
		"github.event.workflow_run.head_repository.full_name == github.repository",
		"ref: ${{ github.event.workflow_run.head_sha }}",
		"Check the tested commit is still main's tip",
		"steps.tip.outputs.current == 'true'",
	} {
		if !strings.Contains(body, want) {
			t.Errorf("docker-publish.yml missing %q", want)
		}
	}
	if strings.Contains(body, "ghcr.io/autumnsgrove/sepia") || strings.Contains(body, "ghcr.io/autumnsgrove/warbler") {
		t.Error("docker-publish.yml publishes another service's image")
	}
}

func TestCIWorkflowShape(t *testing.T) {
	ci := repoFile(t, ".github/workflows/ci.yml")
	for _, want := range []string{
		"name: ci",
		"pull_request:",
		"permissions:",
		"contents: read",
		"  go:",
		"  web:",
		"  guard:",
		"  nocgo:",
		"  coverage:",
		"  deps:",
		"  codeql:",
		"gitleaks/gitleaks-action@",
		"make fuzz-smoke",
		"make test-watcher",
		"go run ./cmd/covercheck",
		"pnpm run lint",
		"pnpm run format:check",
		"bash scripts/guard.sh all",
	} {
		if !strings.Contains(ci, want) {
			t.Errorf(".github/workflows/ci.yml missing %q", want)
		}
	}
}
