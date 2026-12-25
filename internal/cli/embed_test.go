package cli

import (
	"bytes"
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/AutumnsGrove/ink/internal/embedder"
	"github.com/AutumnsGrove/ink/internal/embedjob"
)

// fakeEmbedder is the test door: it records the key it was handed and the batches it was asked for,
// and never leaves the process.
type fakeEmbedder struct {
	model   string
	key     string
	batches [][]string
}

func (f *fakeEmbedder) Model() string { return f.model }

func (f *fakeEmbedder) Embed(_ context.Context, texts []string) (embedder.Result, error) {
	f.batches = append(f.batches, append([]string(nil), texts...))
	vectors := make([][]float32, len(texts))
	for i := range texts {
		vectors[i] = []float32{float32(len(texts[i])), 1}
	}
	return embedder.Result{Vectors: vectors, Model: f.model, Dims: 2, Tokens: 7 * len(texts), CostUSD: 0.001}, nil
}

// embedFixture is a data dir with one imported note, ready for `ink embed`.
func embedFixture(t *testing.T) string {
	t.Helper()
	data := t.TempDir()
	src := writeImportSource(t, map[string]string{
		"Notes/Lamplit.md": "# Lamplit\n\nA lamplit room and a lamp.\n",
	})
	var out, errOut bytes.Buffer
	if code := Run(context.Background(), []string{"import", "-from", src, "-data", data, "-apply"}, &out, &errOut); code != 0 {
		t.Fatalf("import fixture: %d %s", code, errOut.String())
	}
	return data
}

func runEmbedFake(t *testing.T, args []string, fake *fakeEmbedder) (int, string, string) {
	t.Helper()
	var stdout, stderr bytes.Buffer
	code := runEmbedWith(context.Background(), args, &stdout, &stderr, func(key, model string) embedjob.Embedder {
		fake.model = model
		fake.key = key
		return fake
	})
	return code, stdout.String(), stderr.String()
}

func TestEmbed_DryRunIsTheDefaultAndCallsNothing(t *testing.T) {
	data := embedFixture(t)
	fake := &fakeEmbedder{}
	code, out, errOut := runEmbedFake(t, []string{"-data", data}, fake)
	if code != 0 {
		t.Fatalf("embed dry run = %d, stderr %s", code, errOut)
	}
	if !strings.Contains(out, "embed (dry run)") {
		t.Errorf("output does not say it was a dry run: %s", out)
	}
	if !strings.Contains(out, "to embed: 1") {
		t.Errorf("output does not report the planned chunk count: %s", out)
	}
	if len(fake.batches) != 0 {
		t.Errorf("a dry run called the embedder %d time(s)", len(fake.batches))
	}
	if fake.key != "" {
		t.Errorf("a dry run asked for a key")
	}
	if strings.Contains(out, "Lamplit") {
		t.Error("the report names a note; it must carry counts only")
	}
}

func TestEmbed_ApplyEmbedsAndASecondRunIsANoOp(t *testing.T) {
	data := embedFixture(t)
	envFile := filepath.Join(t.TempDir(), "env")
	if err := os.WriteFile(envFile, []byte("INK_OWNER_LOGIN=owner@example.test\nOPENROUTER_KEY=sk-test-not-a-real-key\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	fake := &fakeEmbedder{}
	code, out, errOut := runEmbedFake(t, []string{"-data", data, "-apply", "-env", envFile}, fake)
	if code != 0 {
		t.Fatalf("embed apply = %d, stderr %s", code, errOut)
	}
	if fake.key != "sk-test-not-a-real-key" {
		t.Errorf("the embedder did not receive the file's key")
	}
	if fake.model != embedder.DefaultModel {
		t.Errorf("model = %q, want the approved default %q", fake.model, embedder.DefaultModel)
	}
	if !strings.Contains(out, "embedded: 1 chunk") {
		t.Errorf("apply output does not report the embedded chunk: %s", out)
	}
	if strings.Contains(out, "sk-test-not-a-real-key") || strings.Contains(errOut, "sk-test-not-a-real-key") {
		t.Error("the output echoes the API key")
	}

	again := &fakeEmbedder{}
	code, out, _ = runEmbedFake(t, []string{"-data", data, "-apply", "-env", envFile}, again)
	if code != 0 {
		t.Fatalf("second apply = %d", code)
	}
	if len(again.batches) != 0 {
		t.Errorf("a second run called the embedder %d time(s), want none", len(again.batches))
	}
	if !strings.Contains(out, "embedded: 0 chunk") {
		t.Errorf("second run output: %s", out)
	}
}

func TestEmbed_ApplyWithoutAKeyFailsNamingItAndCallsNothing(t *testing.T) {
	data := embedFixture(t)
	envFile := filepath.Join(t.TempDir(), "env")
	if err := os.WriteFile(envFile, []byte("INK_OWNER_LOGIN=owner@example.test\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("OPENROUTER_KEY", "")
	fake := &fakeEmbedder{}
	code, _, errOut := runEmbedFake(t, []string{"-data", data, "-apply", "-env", envFile}, fake)
	if code != 1 {
		t.Fatalf("apply without a key = %d, want 1", code)
	}
	if !strings.Contains(errOut, "OPENROUTER_KEY") {
		t.Errorf("the error does not name OPENROUTER_KEY: %s", errOut)
	}
	if len(fake.batches) != 0 {
		t.Errorf("a run without a key called the embedder")
	}
}

func TestEmbed_BadFlagsAndUnknownDataDir(t *testing.T) {
	fake := &fakeEmbedder{}
	code, _, _ := runEmbedFake(t, []string{"-nope"}, fake)
	if code != 2 {
		t.Errorf("bad flag = %d, want 2", code)
	}
	if code, _, _ := runEmbedFake(t, []string{"-data", filepath.Join(t.TempDir(), "nope"), "-apply"}, fake); code != 1 {
		t.Errorf("missing data dir = %d, want 1", code)
	}
}

func TestEmbed_ModelFlagOverridesTheDefaultAndOpenRouterKeyFromEnv(t *testing.T) {
	data := embedFixture(t)
	t.Setenv("OPENROUTER_KEY", "sk-test-from-env")
	envFile := filepath.Join(t.TempDir(), "absent-env")
	fake := &fakeEmbedder{}
	code, _, errOut := runEmbedFake(t, []string{"-data", data, "-apply", "-env", envFile, "-model", "vendor/embed-test"}, fake)
	if code != 0 {
		t.Fatalf("apply = %d, stderr %s", code, errOut)
	}
	if fake.model != "vendor/embed-test" {
		t.Errorf("model = %q, want the flag's value", fake.model)
	}
	if fake.key != "sk-test-from-env" {
		t.Errorf("the key did not fall back to the process environment")
	}
}
