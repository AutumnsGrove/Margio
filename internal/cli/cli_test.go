package cli

import (
	"bytes"
	"context"
	"strings"
	"testing"
)

func run(t *testing.T, args ...string) (code int, stdout, stderr string) {
	t.Helper()
	var out, err bytes.Buffer
	code = Run(context.Background(), args, &out, &err)
	return code, out.String(), err.String()
}

func TestVersionHappy(t *testing.T) {
	code, out, errOut := run(t, "version")
	if code != 0 {
		t.Fatalf("exit = %d, want 0 (stderr %q)", code, errOut)
	}
	if strings.TrimSpace(out) == "" {
		t.Errorf("version printed nothing")
	}
}

func TestUnknownCommandBad(t *testing.T) {
	code, out, errOut := run(t, "sync-now")
	if code != 2 {
		t.Fatalf("exit = %d, want 2", code)
	}
	if out != "" {
		t.Errorf("stdout = %q, want empty for a bad command", out)
	}
	if !strings.Contains(errOut, "unknown command") {
		t.Errorf("stderr = %q, want an unknown-command message", errOut)
	}
}

func TestNoArgsSad(t *testing.T) {
	code, _, errOut := run(t)
	if code != 2 {
		t.Fatalf("exit = %d, want 2", code)
	}
	if !strings.Contains(errOut, "Usage:") {
		t.Errorf("stderr = %q, want usage text", errOut)
	}
}

func TestServeBadFlagSad(t *testing.T) {
	code, _, errOut := run(t, "serve", "-nope")
	if code != 2 {
		t.Fatalf("exit = %d, want 2", code)
	}
	if !strings.Contains(errOut, "flag provided but not defined") {
		t.Errorf("stderr = %q, want flag error", errOut)
	}
}
