import { describe, expect, it } from 'vitest';

import {
  deviceLabel,
  diffCounts,
  formatWhen,
  versionDiff,
  versionKindLabel,
  versionSummary,
} from './history';

describe('the version diff (G3)', () => {
  it('marks every line of a first version as an addition', () => {
    const diff = versionDiff(null, '# One\n\nTwo\n');
    expect(diff).toEqual([
      { mark: '+', text: '# One' },
      { mark: '+', text: '' },
      { mark: '+', text: 'Two' },
    ]);
  });

  it('shows removed and added lines with context and collapses long unchanged stretches', () => {
    const before = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join('\n') + '\n';
    const after = before.replace('line 10', 'line ten');
    const diff = versionDiff(before, after);
    expect(diff.some((l) => l.mark === '…')).toBe(true);
    expect(diff.find((l) => l.mark === '-')?.text).toBe('line 10');
    expect(diff.find((l) => l.mark === '+')?.text).toBe('line ten');
    expect(diff.filter((l) => l.mark === '=').map((l) => l.text)).toEqual([
      'line 1',
      'line 2',
      'line 3',
      'line 7',
      'line 8',
      'line 9',
      'line 11',
      'line 12',
      'line 13',
      'line 18',
      'line 19',
      'line 20',
    ]);
    expect(diffCounts(diff)).toEqual({ added: 1, removed: 1 });
  });

  it('returns nothing when the lines are identical', () => {
    expect(versionDiff('same\n', 'same\n')).toEqual([]);
    expect(diffCounts([])).toEqual({ added: 0, removed: 0 });
  });

  it('handles an emptied note and a note created from empty', () => {
    expect(versionDiff('gone\n', '')).toEqual([{ mark: '-', text: 'gone' }]);
    expect(versionDiff('', 'new\n')).toEqual([{ mark: '+', text: 'new' }]);
  });
});

describe('version labels', () => {
  it('names the kinds the server records', () => {
    expect(versionKindLabel('create')).toBe('Created');
    expect(versionKindLabel('update')).toBe('Edited');
    expect(versionKindLabel('restore')).toBe('Restored');
    expect(versionKindLabel('import')).toBe('import');
  });

  it('summarises a change from its diff counts', () => {
    expect(versionSummary('create', { added: 4, removed: 0 })).toBe('First version');
    expect(versionSummary('update', { added: 3, removed: 1 })).toBe('+3 −1 lines');
    expect(versionSummary('update', { added: 0, removed: 0 })).toBe('No line changes');
    expect(versionSummary('move', { added: 0, removed: 0 })).toBe('Moved in the vault');
  });

  it('labels devices: this one by name, reserved attributions by what they are, others generically', () => {
    expect(deviceLabel('dev-1', 'dev-1', 'Autumn’s iPhone')).toBe('Autumn’s iPhone');
    expect(deviceLabel('fs', 'dev-1', 'x')).toBe('Changed on disk');
    expect(deviceLabel('rename', 'dev-1', 'x')).toBe('Renamed links');
    expect(deviceLabel('other-uuid', 'dev-1', 'x')).toBe('Another device');
    expect(deviceLabel('', 'dev-1', 'x')).toBe('Unknown device');
  });

  it('formats today, yesterday and other years relative to the injected clock', () => {
    const now = new Date(2026, 11, 22, 10, 0).getTime();
    const earlierToday = new Date(2026, 11, 22, 9, 41).getTime();
    const yesterday = new Date(2026, 11, 21, 18, 2).getTime();
    const older = new Date(2026, 11, 2, 12, 0).getTime();
    const lastYear = new Date(2025, 11, 30, 8, 5).getTime();
    expect(formatWhen(earlierToday, now)).toBe('Today 09:41');
    expect(formatWhen(yesterday, now)).toBe('Yesterday 18:02');
    expect(formatWhen(older, now)).toBe('Dec 2');
    expect(formatWhen(lastYear, now)).toBe('Dec 30, 2025');
  });
});
