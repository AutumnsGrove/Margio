/**
 * Content addressing: SHA-256 hex of the UTF-8 bytes, the same as `internal/sync.Hash`. Synchronous on
 * purpose (see the STACK.md row for @noble/hashes): the sync client hashes inside a replica transaction.
 */
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';

export function sha256Hex(text: string): string {
  return bytesToHex(sha256(utf8ToBytes(text)));
}

/** SHA-256 hex of raw bytes (attachment blobs are hashed by their content, like the server's). */
export function sha256Bytes(bytes: Uint8Array): string {
  return bytesToHex(sha256(bytes));
}

/** The HashFn the sync client expects (async shape, resolves immediately). */
export async function hashContent(text: string): Promise<string> {
  return sha256Hex(text);
}
