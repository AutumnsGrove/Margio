package vault

import (
	"testing"
	"time"
)

func TestParseDailySettings(t *testing.T) {
	cases := []struct {
		name string
		in   string
		zone string
		day  int
	}{
		{"empty", "", DefaultZone, DefaultDayStart},
		{"no frontmatter", "just a note\n", DefaultZone, DefaultDayStart},
		{"defaults written out", "---\ntimezone: America/New_York\nday_start: 0\n---\n", "America/New_York", 0},
		{"central and 3 am", "---\ntimezone: America/Chicago\nday_start: 3\n---\n\nbody\n", "America/Chicago", 3},
		{"pacific and 4 am", "---\r\ntimezone: \"America/Los_Angeles\"\r\nday_start: 4\r\n---\r\n", "America/Los_Angeles", 4},
		{"utc", "---\ntimezone: UTC\nday_start: 0\n---\n", "UTC", 0},
		{"extra keys kept out", "---\ntitle: Settings\nmood: calm\ntimezone: Europe/Paris\n---\n", "Europe/Paris", 0},
		{"bad zone falls back", "---\ntimezone: Atlantis/Lost\nday_start: 4\n---\n", DefaultZone, 4},
		{"bad day start falls back", "---\ntimezone: America/Denver\nday_start: 5\n---\n", "America/Denver", DefaultDayStart},
		{"non-numeric day start", "---\ntimezone: America/Denver\nday_start: soon\n---\n", "America/Denver", DefaultDayStart},
		{"malformed block is text", "---\ntimezone: Europe/Paris\n", DefaultZone, DefaultDayStart},
		{"uppercase keys", "---\nTimezone: Pacific/Honolulu\nDay_Start: 3\n---\n", "Pacific/Honolulu", 3},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := ParseDailySettings(tc.in)
			if got.Timezone != tc.zone || got.DayStart != tc.day {
				t.Fatalf("ParseDailySettings(%q) = %+v, want zone %q day %d", tc.in, got, tc.zone, tc.day)
			}
		})
	}
}

func TestComputeToday(t *testing.T) {
	at := func(s string) time.Time {
		t.Helper()
		v, err := time.Parse(time.RFC3339, s)
		if err != nil {
			t.Fatalf("parse %s: %v", s, err)
		}
		return v
	}
	cases := []struct {
		name     string
		now      string
		settings DailySettings
		date     string
		path     string
		clock    string
	}{
		{
			name:     "morning in New York",
			now:      "2026-12-21T14:02:00Z",
			settings: DailySettings{Timezone: "America/New_York", DayStart: 0},
			date:     "2026-12-21",
			path:     "Journal/2026/2026-12-21.md",
			clock:    "09:02",
		},
		{
			name:     "just before midnight is still the same day",
			now:      "2026-12-22T04:59:00Z",
			settings: DailySettings{Timezone: "America/New_York", DayStart: 0},
			date:     "2026-12-21",
			path:     "Journal/2026/2026-12-21.md",
			clock:    "23:59",
		},
		{
			name:     "3 am day start opens yesterday before 3",
			now:      "2026-12-21T07:30:00Z",
			settings: DailySettings{Timezone: "America/New_York", DayStart: 3},
			date:     "2026-12-20",
			path:     "Journal/2026/2026-12-20.md",
			clock:    "02:30",
		},
		{
			name:     "3 am day start opens today at 3",
			now:      "2026-12-21T08:00:00Z",
			settings: DailySettings{Timezone: "America/New_York", DayStart: 3},
			date:     "2026-12-21",
			path:     "Journal/2026/2026-12-21.md",
			clock:    "03:00",
		},
		{
			name:     "4 am day start opens today at 4",
			now:      "2026-12-21T09:00:00Z",
			settings: DailySettings{Timezone: "America/New_York", DayStart: 4},
			date:     "2026-12-21",
			path:     "Journal/2026/2026-12-21.md",
			clock:    "04:00",
		},
		{
			name:     "4 am day start is still yesterday at 3:59",
			now:      "2026-12-21T08:59:00Z",
			settings: DailySettings{Timezone: "America/New_York", DayStart: 4},
			date:     "2026-12-20",
			path:     "Journal/2026/2026-12-20.md",
			clock:    "03:59",
		},
		{
			// Spring forward 2026-03-08: 02:00 EST becomes 03:00 EDT at 07:00Z.
			name:     "spring forward before the change",
			now:      "2026-03-08T06:30:00Z",
			settings: DailySettings{Timezone: "America/New_York", DayStart: 3},
			date:     "2026-03-07",
			path:     "Journal/2026/2026-03-07.md",
			clock:    "01:30",
		},
		{
			name:     "spring forward after the change",
			now:      "2026-03-08T07:30:00Z",
			settings: DailySettings{Timezone: "America/New_York", DayStart: 3},
			date:     "2026-03-08",
			path:     "Journal/2026/2026-03-08.md",
			clock:    "03:30",
		},
		{
			// Fall back 2026-11-01: 01:30 happens twice, once in EDT and once in EST.
			name:     "fall back first 1:30",
			now:      "2026-11-01T05:30:00Z",
			settings: DailySettings{Timezone: "America/New_York", DayStart: 3},
			date:     "2026-10-31",
			path:     "Journal/2026/2026-10-31.md",
			clock:    "01:30",
		},
		{
			name:     "fall back second 1:30",
			now:      "2026-11-01T06:30:00Z",
			settings: DailySettings{Timezone: "America/New_York", DayStart: 3},
			date:     "2026-10-31",
			path:     "Journal/2026/2026-10-31.md",
			clock:    "01:30",
		},
		{
			name:     "fall back after 3 am",
			now:      "2026-11-01T08:30:00Z",
			settings: DailySettings{Timezone: "America/New_York", DayStart: 3},
			date:     "2026-11-01",
			path:     "Journal/2026/2026-11-01.md",
			clock:    "03:30",
		},
		{
			name:     "zone change moves the day at the same instant in New York",
			now:      "2026-12-21T02:30:00Z",
			settings: DailySettings{Timezone: "America/New_York", DayStart: 0},
			date:     "2026-12-20",
			path:     "Journal/2026/2026-12-20.md",
			clock:    "21:30",
		},
		{
			name:     "zone change moves the day at the same instant in UTC",
			now:      "2026-12-21T02:30:00Z",
			settings: DailySettings{Timezone: "UTC", DayStart: 0},
			date:     "2026-12-21",
			path:     "Journal/2026/2026-12-21.md",
			clock:    "02:30",
		},
		{
			name:     "year boundary uses the year of the logical day",
			now:      "2027-01-01T03:30:00Z",
			settings: DailySettings{Timezone: "America/New_York", DayStart: 3},
			date:     "2026-12-31",
			path:     "Journal/2026/2026-12-31.md",
			clock:    "22:30",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := ComputeToday(at(tc.now), tc.settings)
			if got.Date != tc.date || got.Path != tc.path || got.Time != tc.clock {
				t.Fatalf("ComputeToday = %+v, want date %s path %s time %s", got, tc.date, tc.path, tc.clock)
			}
			if got.Zone != tc.settings.Timezone || got.DayStart != tc.settings.DayStart {
				t.Fatalf("ComputeToday settings = %+v, want %+v", got, tc.settings)
			}
		})
	}
}

func TestComputeTodayFallsBackForUnknownZone(t *testing.T) {
	now := time.Date(2026, 12, 21, 14, 2, 0, 0, time.UTC)
	got := ComputeToday(now, DailySettings{Timezone: "Atlantis/Lost", DayStart: 9})
	if got.Zone != DefaultZone || got.DayStart != DefaultDayStart {
		t.Fatalf("fallback = %+v, want default zone and day start", got)
	}
	if got.Path != "Journal/2026/2026-12-21.md" || got.Time != "09:02" {
		t.Fatalf("fallback path/time = %s %s", got.Path, got.Time)
	}
}

func FuzzParseDailySettings(f *testing.F) {
	f.Add("")
	f.Add("---\ntimezone: America/New_York\nday_start: 3\n---\n")
	f.Add("---\ntimezone: Atlantis/Lost\nday_start: nope\n---\n")
	f.Add("---\r\ntimezone: \"UTC\"\r\n")
	f.Add("---\n---\n")
	f.Fuzz(func(t *testing.T, content string) {
		got := ParseDailySettings(content)
		if got.DayStart != 0 && got.DayStart != 3 && got.DayStart != 4 {
			t.Fatalf("day start %d outside the allowed set", got.DayStart)
		}
		if _, err := time.LoadLocation(got.Timezone); err != nil {
			t.Fatalf("zone %q is not loadable: %v", got.Timezone, err)
		}
		// The rule never panics and always produces a valid daily path shape.
		day := ComputeToday(time.Date(2026, 12, 21, 14, 2, 0, 0, time.UTC), got)
		if day.Date == "" || day.Path == "" || day.Time == "" {
			t.Fatalf("empty today result: %+v", day)
		}
	})
}
