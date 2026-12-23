import { describe, expect, it } from 'vitest';

import { ApiError } from '../api/client';
import { describeSyncFailure } from './syncstatus';

describe('describing a failed sync (issue #35)', () => {
  it('happy: a network failure is offline and says to check Tailscale', () => {
    const failure = describeSyncFailure(new TypeError('Load failed'));
    expect(failure.dot).toBe('offline');
    expect(failure.reason).toMatch(/Could not reach the server/);
    expect(failure.reason).toMatch(/Tailscale/);
  });

  it('bad: a server answer is a failure, not Offline, and names the status', () => {
    const refused = describeSyncFailure(new ApiError('forbidden', 403, 'no'));
    expect(refused.dot).toBe('failed');
    expect(refused.reason).toMatch(/refused this device \(403\)/);
    const down = describeSyncFailure(new ApiError('internal', 503, 'down'));
    expect(down.dot).toBe('failed');
    expect(down.reason).toMatch(/problem \(503\)/);
    const other = describeSyncFailure(new ApiError('invalid', 400, 'bad'));
    expect(other.reason).toBe('The server answered 400.');
  });

  it('sad: an unknown error keeps a generic sentence and never echoes a note path', () => {
    const failure = describeSyncFailure(new Error('sync: Journal/Secret title.md is missing'));
    expect(failure.dot).toBe('failed');
    expect(failure.reason).toBe('The sync did not finish. Try again.');
    expect(failure.reason).not.toContain('Secret title');
  });
});
