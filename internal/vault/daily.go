package vault

import (
	"strconv"
	"strings"
	"time"
	_ "time/tzdata" // distroless has no zoneinfo; the zone database ships in the binary (D75)
)

// The daily-note settings (docs/BUILD.md §3, D42, D75). They live in _ink/settings.md so they sync and
// survive a restore; missing, malformed or out-of-range values fall back to the defaults.
const (
	SettingsPath    = "_ink/settings.md"
	DefaultZone     = "America/New_York"
	DefaultDayStart = 0
)

// DailySettings is the validated pair the daily rule reads. Only 0, 3 and 4 are valid day starts.
type DailySettings struct {
	Timezone string
	DayStart int
}

// Today is the server's answer for the logical day (docs/BUILD.md §4 GET /api/today).
type Today struct {
	Date     string `json:"date"`
	Path     string `json:"path"`
	Time     string `json:"time"`
	Zone     string `json:"zone"`
	DayStart int    `json:"day_start"`
}

// ParseDailySettings reads timezone and day_start from the frontmatter of _ink/settings.md. Invalid or
// missing values become the defaults; the function never fails, so a hand-edited settings file can never
// block capture. The frontmatter block must be the first thing in the file and close with `---`.
func ParseDailySettings(content string) DailySettings {
	out := DailySettings{Timezone: DefaultZone, DayStart: DefaultDayStart}
	lines, ok := frontmatterLines(content)
	if !ok {
		return out
	}
	for _, raw := range lines {
		line := strings.TrimRight(raw, "\r")
		trimmed := strings.TrimSpace(line)
		key, value, found := strings.Cut(trimmed, ":")
		if !found {
			continue
		}
		switch strings.ToLower(strings.TrimSpace(key)) {
		case "timezone":
			if zone := unquoteYAML(strings.TrimSpace(value)); zone != "" {
				if _, err := time.LoadLocation(zone); err == nil {
					out.Timezone = zone
				}
			}
		case "day_start":
			if n, err := strconv.Atoi(unquoteYAML(strings.TrimSpace(value))); err == nil {
				if n == 0 || n == 3 || n == 4 {
					out.DayStart = n
				}
			}
		}
	}
	return out
}

// frontmatterLines returns the lines between the leading `---` and its closing fence. A file without a
// complete block has no frontmatter (a malformed block is text, per docs/BUILD.md §3).
func frontmatterLines(content string) ([]string, bool) {
	var rest string
	switch {
	case strings.HasPrefix(content, "---\n"):
		rest = content[len("---\n"):]
	case strings.HasPrefix(content, "---\r\n"):
		rest = content[len("---\r\n"):]
	default:
		return nil, false
	}
	lines := strings.Split(rest, "\n")
	for i, line := range lines {
		trimmed := strings.TrimRight(line, "\r")
		if trimmed == "---" || trimmed == "..." {
			return lines[:i], true
		}
	}
	return nil, false
}

func unquoteYAML(value string) string {
	if len(value) >= 2 {
		if (value[0] == '"' && value[len(value)-1] == '"') || (value[0] == '\'' && value[len(value)-1] == '\'') {
			return value[1 : len(value)-1]
		}
	}
	return value
}

// ComputeToday is the daily rule (D42, D75): the day starts at midnight by default or at 3 or 4 am, in
// the one home time zone; before the day-start hour the logical day is the previous date. The capture
// clock is always the wall clock in the home zone, even when it points at the previous day's note.
func ComputeToday(now time.Time, s DailySettings) Today {
	zone := s.Timezone
	dayStart := s.DayStart
	loc, err := time.LoadLocation(zone)
	if err != nil {
		zone, dayStart = DefaultZone, DefaultDayStart
		loc, _ = time.LoadLocation(DefaultZone)
	}
	if dayStart != 0 && dayStart != 3 && dayStart != 4 {
		dayStart = DefaultDayStart
	}
	local := now.In(loc)
	day := local
	if local.Hour() < dayStart {
		day = day.AddDate(0, 0, -1)
	}
	date := day.Format("2006-01-02")
	return Today{
		Date:     date,
		Path:     "Journal/" + day.Format("2006") + "/" + date + ".md",
		Time:     local.Format("15:04"),
		Zone:     zone,
		DayStart: dayStart,
	}
}
