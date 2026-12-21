package server

import (
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/AutumnsGrove/ink/internal/store"
	"github.com/AutumnsGrove/ink/internal/sync"
)

type todayBody struct {
	Date     string `json:"date"`
	Path     string `json:"path"`
	Time     string `json:"time"`
	Zone     string `json:"zone"`
	DayStart int    `json:"day_start"`
}

func newTodayServer(t *testing.T, now time.Time) (http.Handler, *store.Store) {
	t.Helper()
	s, err := store.Open(t.Context(), t.TempDir())
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	t.Cleanup(func() { _ = s.Close() })
	eng := sync.New(s).WithClock(func() time.Time { return now })
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	h := New("r99.abc1234", log, testStatic(), testConfig(),
		WithData(s, eng), WithClock(func() time.Time { return now })).Handler()
	return h, s
}

func TestTodayHappyDefaults(t *testing.T) {
	h, _ := newTodayServer(t, time.Date(2026, 12, 21, 14, 2, 0, 0, time.UTC))
	rec := request(t, h, http.MethodGet, "/api/today", "example.test", authed())
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d: %s", rec.Code, rec.Body.String())
	}
	var got todayBody
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatalf("body: %v", err)
	}
	want := todayBody{
		Date:     "2026-12-21",
		Path:     "Journal/2026/2026-12-21.md",
		Time:     "09:02",
		Zone:     "America/New_York",
		DayStart: 0,
	}
	if got != want {
		t.Fatalf("/api/today = %+v, want %+v", got, want)
	}
}

func TestTodayReadsSettingsBeforeDayStart(t *testing.T) {
	h, _ := newTodayServer(t, time.Date(2026, 12, 21, 9, 30, 0, 0, time.UTC))
	pushNote(t, h, "dev1", 1, "_ink/settings.md", "---\ntimezone: America/Los_Angeles\nday_start: 3\n---\n")
	rec := request(t, h, http.MethodGet, "/api/today", "example.test", authed())
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d: %s", rec.Code, rec.Body.String())
	}
	var got todayBody
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatalf("body: %v", err)
	}
	// 09:30Z is 01:30 in Los Angeles, before the 3 am day start: the logical day is the 20th.
	want := todayBody{
		Date:     "2026-12-20",
		Path:     "Journal/2026/2026-12-20.md",
		Time:     "01:30",
		Zone:     "America/Los_Angeles",
		DayStart: 3,
	}
	if got != want {
		t.Fatalf("/api/today = %+v, want %+v", got, want)
	}
}

func TestTodayMalformedSettingsFallsBack(t *testing.T) {
	h, _ := newTodayServer(t, time.Date(2026, 12, 21, 14, 2, 0, 0, time.UTC))
	pushNote(t, h, "dev1", 1, "_ink/settings.md", "---\ntimezone: Atlantis/Lost\nday_start: 9\n---\n")
	rec := request(t, h, http.MethodGet, "/api/today", "example.test", authed())
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d: %s", rec.Code, rec.Body.String())
	}
	var got todayBody
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatalf("body: %v", err)
	}
	if got.Zone != "America/New_York" || got.DayStart != 0 || got.Date != "2026-12-21" || got.Time != "09:02" {
		t.Fatalf("/api/today = %+v, want the defaults", got)
	}
}

func TestTodayZoneChangeLeavesTheExistingNote(t *testing.T) {
	h, _ := newTodayServer(t, time.Date(2026, 12, 21, 2, 30, 0, 0, time.UTC))
	// The 20th already has a note in New York.
	pushNote(t, h, "dev1", 1, "Journal/2026/2026-12-20.md", "- 21:30 an evening thought\n")
	// Move the home zone to UTC: the same instant is now the 21st.
	ok := pushNote(t, h, "dev1", 2, "_ink/settings.md", "---\ntimezone: UTC\nday_start: 0\n---\n")
	if ok.Result != sync.ResultOK {
		t.Fatalf("settings push = %+v", ok)
	}
	rec := request(t, h, http.MethodGet, "/api/today", "example.test", authed())
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d: %s", rec.Code, rec.Body.String())
	}
	var got todayBody
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatalf("body: %v", err)
	}
	if got.Date != "2026-12-21" || got.Path != "Journal/2026/2026-12-21.md" || got.Time != "02:30" || got.Zone != "UTC" {
		t.Fatalf("/api/today = %+v, want the 21st in UTC", got)
	}
	// The 20th's note is still there, untouched.
	note := request(t, h, http.MethodGet, "/api/notes/Journal/2026/2026-12-20.md", "example.test", authed())
	if note.Code != http.StatusOK {
		t.Fatalf("existing note = %d: %s", note.Code, note.Body.String())
	}
	// The settings file itself stays hidden from the note list.
	list := request(t, h, http.MethodGet, "/api/notes", "example.test", authed())
	if list.Body.Len() == 0 || strings.Contains(list.Body.String(), "_ink/settings.md") {
		t.Fatalf("note list leaked the settings file: %s", list.Body.String())
	}
}

func TestTodayNeedsIdentity(t *testing.T) {
	h, _ := newTodayServer(t, time.Date(2026, 12, 21, 14, 2, 0, 0, time.UTC))
	rec := request(t, h, http.MethodGet, "/api/today", "example.test", nil)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("status without identity = %d, want 403", rec.Code)
	}
}

func TestTodaySadStoreClosed(t *testing.T) {
	h, s := newTodayServer(t, time.Date(2026, 12, 21, 14, 2, 0, 0, time.UTC))
	if err := s.Close(); err != nil {
		t.Fatalf("close store: %v", err)
	}
	rec := request(t, h, http.MethodGet, "/api/today", "example.test", authed())
	if rec.Code != http.StatusInternalServerError {
		t.Fatalf("status on closed store = %d, want 500", rec.Code)
	}
	if strings.Contains(rec.Body.String(), "sql") {
		t.Fatalf("error body leaks the store error: %s", rec.Body.String())
	}
}
