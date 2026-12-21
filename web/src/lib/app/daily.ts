/**
 * The daily-note rule on the device (D42, D75): the same arithmetic as `vault.ComputeToday` so the client
 * can work offline when `/api/today` cannot be reached. The home zone and day start come from the cached
 * settings, never from the device's own zone.
 */

export interface TodayInfo {
  date: string;
  path: string;
  time: string;
  zone: string;
  day_start: number;
}

export const DEFAULT_ZONE = 'America/New_York';
export const DEFAULT_DAY_START = 0;

export const ZONES: { id: string; label: string }[] = [
  { id: 'America/New_York', label: 'Eastern' },
  { id: 'America/Chicago', label: 'Central' },
  { id: 'America/Denver', label: 'Mountain' },
  { id: 'America/Los_Angeles', label: 'Pacific' },
  { id: 'UTC', label: 'UTC' },
];

export const DAY_STARTS: { value: number; label: string }[] = [
  { value: 0, label: 'Midnight' },
  { value: 3, label: '3 am' },
  { value: 4, label: '4 am' },
];

export function validDayStart(n: number): boolean {
  return n === 0 || n === 3 || n === 4;
}

export function dailyPath(date: string): string {
  return `Journal/${date.slice(0, 4)}/${date}.md`;
}

const pad = (n: number): string => String(n).padStart(2, '0');

interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

function zonedParts(now: Date, zone: string): ZonedParts | null {
  try {
    const fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    const parts = fmt.formatToParts(now);
    const num = (type: Intl.DateTimeFormatPartTypes): number => {
      const found = parts.find((p) => p.type === type);
      return found ? Number(found.value) : NaN;
    };
    const out = {
      year: num('year'),
      month: num('month'),
      day: num('day'),
      hour: num('hour') % 24,
      minute: num('minute'),
    };
    if (Object.values(out).some((n) => !Number.isFinite(n))) return null;
    return out;
  } catch {
    return null;
  }
}

function isoFromUTC(d: Date): string {
  return `${String(d.getUTCFullYear()).padStart(4, '0')}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

/** Today's date, note path and capture time for `now` in the home zone under the day-start rule. */
export function computeToday(now: Date, zone: string, dayStart: number): TodayInfo {
  let z = zone;
  let start = validDayStart(dayStart) ? dayStart : DEFAULT_DAY_START;
  let parts = zonedParts(now, z);
  if (!parts) {
    z = DEFAULT_ZONE;
    start = validDayStart(dayStart) ? dayStart : DEFAULT_DAY_START;
    parts = zonedParts(now, z);
  }
  if (!parts) {
    // An environment without time-zone data at all: keep the rule answerable with the device clock.
    const y = now.getFullYear();
    const m = now.getMonth() + 1;
    const d = now.getDate();
    parts = { year: y, month: m, day: d, hour: now.getHours(), minute: now.getMinutes() };
    z = DEFAULT_ZONE;
  }
  let logical = new Date(Date.UTC(parts.year, parts.month - 1, parts.day));
  if (parts.hour < start) logical = new Date(Date.UTC(parts.year, parts.month - 1, parts.day - 1));
  const date = isoFromUTC(logical);
  return {
    date,
    path: dailyPath(date),
    time: `${pad(parts.hour)}:${pad(parts.minute)}`,
    zone: z,
    day_start: start,
  };
}

/** The same rule with the device clock; used offline and after a settings change. */
export function currentToday(zone: string, dayStart: number): TodayInfo {
  return computeToday(new Date(), zone, dayStart);
}

/** Calendar arithmetic on a YYYY-MM-DD date, free of zone and DST effects. */
export function addDays(date: string, delta: number): string {
  const [y, m, d] = date.split('-').map(Number);
  return isoFromUTC(new Date(Date.UTC(y, m - 1, d + delta)));
}

export function formatDayHeading(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  const parts = new Intl.DateTimeFormat('en-GB', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    timeZone: 'UTC',
  }).formatToParts(new Date(Date.UTC(y, m - 1, d)));
  const get = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((p) => p.type === type)?.value ?? '';
  return `${get('weekday')}, ${get('day')} ${get('month')}`;
}

export function monthHeading(year: number, month: number): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).formatToParts(new Date(Date.UTC(year, month - 1, 1)));
  const get = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((p) => p.type === type)?.value ?? '';
  return `${get('month')} ${get('year')}`;
}

export interface CalendarCell {
  date: string | null;
  day: number | null;
}

/** A Monday-first month grid, padded to whole weeks (the dots come from the caller's note list). */
export function monthCalendar(year: number, month: number): CalendarCell[] {
  const first = new Date(Date.UTC(year, month - 1, 1));
  const lead = (first.getUTCDay() + 6) % 7;
  const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const cells: CalendarCell[] = [];
  for (let i = 0; i < lead; i++) cells.push({ date: null, day: null });
  for (let d = 1; d <= days; d++) {
    cells.push({ date: `${String(year).padStart(4, '0')}-${pad(month)}-${pad(d)}`, day: d });
  }
  while (cells.length % 7 !== 0) cells.push({ date: null, day: null });
  return cells;
}
