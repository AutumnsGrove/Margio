package agent

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/AutumnsGrove/ink/internal/sync"
)

// Config is the agent's on-disk configuration (~/.config/ink-agent/config.json by default).
type Config struct {
	Server      string `json:"server"`
	Folder      string `json:"folder"`
	DeviceName  string `json:"device_name,omitempty"`
	ScanSeconds int    `json:"scan_seconds,omitempty"`
	PollSeconds int    `json:"poll_seconds,omitempty"`
}

// DefaultConfigPath returns ~/.config/ink-agent/config.json.
func DefaultConfigPath() (string, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return "", fmt.Errorf("home directory: %w", err)
	}
	return filepath.Join(home, ".config", "ink-agent", "config.json"), nil
}

// LoadConfig reads a JSON config file.
func LoadConfig(path string) (Config, error) {
	var cfg Config
	data, err := os.ReadFile(path)
	if err != nil {
		return cfg, err
	}
	if err := json.Unmarshal(data, &cfg); err != nil {
		return cfg, fmt.Errorf("parse %s: %w", path, err)
	}
	return cfg, nil
}

// SaveConfig writes a config file with mode 0600 atomically.
func SaveConfig(path string, cfg Config) error {
	if err := cfg.Validate(); err != nil {
		return err
	}
	data, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return fmt.Errorf("encode config: %w", err)
	}
	data = append(data, '\n')
	return writePrivateFile(path, data)
}

// Validate checks the fields the agent needs: an http(s) server URL and a folder path.
func (c Config) Validate() error {
	u, err := url.Parse(strings.TrimSpace(c.Server))
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return errors.New("config: server must be an http or https URL")
	}
	if strings.TrimSpace(c.Folder) == "" {
		return errors.New("config: folder is required")
	}
	return nil
}

// ScanInterval is how often the local folder is checked for changes (default 1 s).
func (c Config) ScanInterval() time.Duration {
	if c.ScanSeconds <= 0 {
		return time.Second
	}
	return time.Duration(c.ScanSeconds) * time.Second
}

// PollInterval is how often the server is asked for changes (default 5 s).
func (c Config) PollInterval() time.Duration {
	if c.PollSeconds <= 0 {
		return 5 * time.Second
	}
	return time.Duration(c.PollSeconds) * time.Second
}

// FileState is one note the mirror tracks: the server head it knows and the local bytes it last saw.
type FileState struct {
	HeadHash  string `json:"head_hash,omitempty"`
	LocalHash string `json:"local_hash,omitempty"`
}

// PendingOp is one outbox entry. MutationID is 0 until the entry is about to be sent; it is never
// rewritten once assigned (D57), so a crash mid-push retries with the same id.
type PendingOp struct {
	MutationID int64  `json:"mutation_id,omitempty"`
	Kind       string `json:"kind"`
	Path       string `json:"path"`
	BaseHash   string `json:"base_hash,omitempty"`
	Content    string `json:"content,omitempty"`
	LocalHash  string `json:"local_hash,omitempty"`
}

// ConflictNotice records one conflict the agent resolved by keeping both sides.
type ConflictNotice struct {
	Path     string `json:"path"`
	CopyPath string `json:"copy_path,omitempty"`
	Kind     string `json:"kind,omitempty"`
	Reason   string `json:"reason,omitempty"`
	Message  string `json:"message"`
	At       int64  `json:"at"`
}

// State is the mirror's persisted replica index, cursor, outbox and notices. It lives beside the config
// in a mode 0600 file (it holds outbox content, never logged).
type State struct {
	DeviceID       string               `json:"device_id"`
	DeviceName     string               `json:"device_name,omitempty"`
	Epoch          string               `json:"epoch,omitempty"`
	Cursor         int64                `json:"cursor"`
	CursorMark     string               `json:"cursor_mark,omitempty"`
	LastMutationID int64                `json:"last_mutation_id"`
	Files          map[string]FileState `json:"files"`
	Outbox         []PendingOp          `json:"outbox,omitempty"`
	Conflicts      []ConflictNotice     `json:"conflicts,omitempty"`
	Skipped        map[string]string    `json:"skipped,omitempty"`
}

func newDeviceID() (string, error) {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "", fmt.Errorf("mint device id: %w", err)
	}
	b[6] = (b[6] & 0x0f) | 0x40
	b[8] = (b[8] & 0x3f) | 0x80
	h := hex.EncodeToString(b[:])
	return h[0:8] + "-" + h[8:12] + "-" + h[12:16] + "-" + h[16:20] + "-" + h[20:32], nil
}

func loadState(path, deviceName string) (State, error) {
	data, err := os.ReadFile(path)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return State{}, fmt.Errorf("read state: %w", err)
	}
	var st State
	if err == nil {
		if err := json.Unmarshal(data, &st); err != nil {
			return State{}, fmt.Errorf("parse state: %w", err)
		}
	}
	if st.DeviceID == "" {
		id, err := newDeviceID()
		if err != nil {
			return State{}, err
		}
		st.DeviceID = id
	}
	if st.DeviceName == "" {
		st.DeviceName = deviceName
	}
	if st.Files == nil {
		st.Files = map[string]FileState{}
	}
	if st.Skipped == nil {
		st.Skipped = map[string]string{}
	}
	return st, nil
}

func saveState(path string, st State) error {
	data, err := json.MarshalIndent(st, "", "  ")
	if err != nil {
		return fmt.Errorf("encode state: %w", err)
	}
	data = append(data, '\n')
	return writePrivateFile(path, data)
}

// writePrivateFile writes data to path atomically (temp file + fsync + rename), mode 0600.
func writePrivateFile(path string, data []byte) error {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return fmt.Errorf("create config dir: %w", err)
	}
	tmp, err := os.CreateTemp(dir, ".tmp-*")
	if err != nil {
		return fmt.Errorf("create temp file: %w", err)
	}
	name := tmp.Name()
	cleanup := func() { _ = os.Remove(name) }
	if err := tmp.Chmod(0o600); err != nil {
		_ = tmp.Close()
		cleanup()
		return fmt.Errorf("chmod temp file: %w", err)
	}
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		cleanup()
		return fmt.Errorf("write temp file: %w", err)
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		cleanup()
		return fmt.Errorf("sync temp file: %w", err)
	}
	if err := tmp.Close(); err != nil {
		cleanup()
		return fmt.Errorf("close temp file: %w", err)
	}
	if err := os.Rename(name, path); err != nil {
		cleanup()
		return fmt.Errorf("replace %s: %w", filepath.Base(path), err)
	}
	return nil
}

// markOf is the fingerprint of one log entry at the cursor (D60), matching the TS client's markOf.
func markOf(e sync.LogEntry) string {
	return strings.Join([]string{
		fmt.Sprint(e.Seq),
		e.Kind,
		e.Path,
		e.FromPath,
		e.HeadHash,
		e.Device,
		fmt.Sprint(e.TS),
	}, "|")
}
