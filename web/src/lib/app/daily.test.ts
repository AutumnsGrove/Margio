import { describe, expect, it } from 'vitest';

import {
  addDays,
  computeToday,
  dailyPath,
  formatDayHeading,
  monthCalendar,
  monthHeading,
} from './daily';

describe('computeToday', () => {
  const at = (iso: string) => new Date(iso);

  it('uses the home zone and the capture wall clock', () => {
    const got = computeToday(at('2026-12-21T14:02:00Z'), 'America/New_York', 0);
    expect(got).toEqual({
      date: '2026-12-21',
      path: 'Journal/2026/2026-12-21.md',
      time: '09:02',
      zone: 'America/New_York',
      day_start: 0,
    });
  });

  it('opens the previous day before a 3 am or 4 am day start', () => {
    expect(computeToday(at('2026-12-21T07:30:00Z'), 'America/New_York', 3)).toMatchObject({
      date: '2026-12-20',
      path: 'Journal/2026/2026-12-20.md',
      time: '02:30',
    });
    expect(computeToday(at('2026-12-21T08:00:00Z'), 'America/New_York', 3).date).toBe('2026-12-21');
    expect(computeToday(at('2026-12-21T08:59:00Z'), 'America/New_York', 4).date).toBe('2026-12-20');
    expect(computeToday(at('2026-12-21T09:00:00Z'), 'America/New_York', 4).date).toBe('2026-12-21');
  });

  it('handles the spring and autumn clock changes', () => {
    // Spring forward 2026-03-08: 02:00 EST becomes 03:00 EDT at 07:00Z.
    expect(computeToday(at('2026-03-08T06:30:00Z'), 'America/New_York', 3)).toMatchObject({
      date: '2026-03-07',
      time: '01:30',
    });
    expect(computeToday(at('2026-03-08T07:30:00Z'), 'America/New_York', 3)).toMatchObject({
      date: '2026-03-08',
      time: '03:30',
    });
    // Fall back 2026-11-01: 01:30 happens twice.
    expect(computeToday(at('2026-11-01T05:30:00Z'), 'America/New_York', 3)).toMatchObject({
      date: '2026-10-31',
      time: '01:30',
    });
    expect(computeToday(at('2026-11-01T06:30:00Z'), 'America/New_York', 3)).toMatchObject({
      date: '2026-10-31',
      time: '01:30',
    });
    expect(computeToday(at('2026-11-01T08:30:00Z'), 'America/New_York', 3)).toMatchObject({
      date: '2026-11-01',
      time: '03:30',
    });
  });

  it('crosses the year boundary with the logical day', () => {
    expect(computeToday(at('2027-01-01T03:30:00Z'), 'America/New_York', 3)).toMatchObject({
      date: '2026-12-31',
      path: 'Journal/2026/2026-12-31.md',
      time: '22:30',
    });
  });

  it('moves to the next day when the zone changes at the same instant', () => {
    expect(computeToday(at('2026-12-21T02:30:00Z'), 'America/New_York', 0).date).toBe('2026-12-20');
    expect(computeToday(at('2026-12-21T02:30:00Z'), 'UTC', 0).date).toBe('2026-12-21');
  });

  it('falls back for a bad zone or day start', () => {
    const got = computeToday(at('2026-12-21T14:02:00Z'), 'Atlantis/Lost', 9);
    expect(got.zone).toBe('America/New_York');
    expect(got.day_start).toBe(0);
    expect(got.date).toBe('2026-12-21');
  });

  it('accepts the valid day starts only', () => {
    for (const s of [0, 3, 4]) {
      expect(computeToday(at('2026-12-21T14:02:00Z'), 'UTC', s).day_start).toBe(s);
    }
    for (const s of [1, 2, 5, -1]) {
      expect(computeToday(at('2026-12-21T14:02:00Z'), 'UTC', s).day_start).toBe(0);
    }
  });
});

describe('date helpers', () => {
  it('builds the journal path', () => {
    expect(dailyPath('2026-03-08')).toBe('Journal/2026/2026-03-08.md');
  });

  it('moves calendar days across months, years and DST', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(addDays('2026-03-08', 1)).toBe('2026-03-09');
    expect(addDays('2024-02-28', 1)).toBe('2024-02-29');
  });

  it('formats the day heading and month heading', () => {
    expect(formatDayHeading('2026-12-21')).toBe('Monday, 21 December');
    expect(monthHeading(2026, 12)).toBe('December 2026');
  });

  it('lays out a month calendar as Monday-first weeks', () => {
    // December 2026 starts on a Tuesday.
    const cells = monthCalendar(2026, 12);
    expect(cells[0]).toEqual({ date: null, day: null });
    expect(cells[1]).toEqual({ date: '2026-12-01', day: 1 });
    expect(cells.length % 7).toBe(0);
    expect(cells.filter((c) => c.date !== null)).toHaveLength(31);
    expect(cells.find((c) => c.date === '2026-12-31')?.day).toBe(31);
  });
});
