/**
 * Turning a failed sync pass into the honest one-line reason Settings > Sync shows (issue #35).
 *
 * A network failure (fetch throws a TypeError / AbortError) is "Could not reach the server". An HTTP
 * answer is the server speaking — an auth refusal, a 5xx, a protocol error — and must not be labelled
 * Offline. Client error messages are never shown verbatim: they can name a note path (a title).
 */
import { ApiError } from '../api/client';

export interface SyncFailure {
  /** The dot/state to show: offline for a network failure, failed for a server answer or anything else. */
  dot: 'offline' | 'failed';
  reason: string;
}

/** Describes why a sync pass failed in words safe to show on the settings screen. */
export function describeSyncFailure(err: unknown): SyncFailure {
  if (err instanceof ApiError) {
    if (err.status === 401 || err.status === 403) {
      return {
        dot: 'failed',
        reason: `The server refused this device (${err.status}). Tailscale may not be passing your login through.`,
      };
    }
    if (err.status >= 500) {
      return {
        dot: 'failed',
        reason: `The server had a problem (${err.status}). Try again in a moment.`,
      };
    }
    return { dot: 'failed', reason: `The server answered ${err.status}.` };
  }
  if (err instanceof TypeError || (err instanceof Error && err.name === 'AbortError')) {
    return {
      dot: 'offline',
      reason: 'Could not reach the server. Check that Tailscale is connected on this device.',
    };
  }
  return { dot: 'failed', reason: 'The sync did not finish. Try again.' };
}
