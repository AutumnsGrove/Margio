import { describe, expect, it } from 'vitest';

import { buildZip, crc32, exportName } from './zip';

const enc = new TextEncoder();
const dec = new TextDecoder();

interface ParsedEntry {
  path: string;
  data: string;
  crc: number;
  method: number;
  flags: number;
}

/** Independent reader for store-only zips: walks the central directory and slices each local entry. */
function readZip(bytes: Uint8Array): ParsedEntry[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const endAt = bytes.length - 22;
  expect(view.getUint32(endAt, true)).toBe(0x06054b50);
  const count = view.getUint16(endAt + 10, true);
  const cdOffset = view.getUint32(endAt + 16, true);
  const out: ParsedEntry[] = [];
  let at = cdOffset;
  for (let i = 0; i < count; i++) {
    expect(view.getUint32(at, true)).toBe(0x02014b50);
    const method = view.getUint16(at + 10, true);
    const flags = view.getUint16(at + 8, true);
    const crc = view.getUint32(at + 16, true);
    const size = view.getUint32(at + 24, true);
    const nameLen = view.getUint16(at + 28, true);
    const extraLen = view.getUint16(at + 30, true);
    const commentLen = view.getUint16(at + 32, true);
    const localAt = view.getUint32(at + 42, true);
    const name = dec.decode(bytes.subarray(at + 46, at + 46 + nameLen));
    const lNameLen = view.getUint16(localAt + 26, true);
    const lExtraLen = view.getUint16(localAt + 28, true);
    const dataAt = localAt + 30 + lNameLen + lExtraLen;
    const data = dec.decode(bytes.subarray(dataAt, dataAt + size));
    out.push({ path: name, data, crc, method, flags });
    at += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

describe('the export-all zip (G8, D79)', () => {
  it('computes the standard CRC-32 vectors', () => {
    expect(crc32(enc.encode('123456789'))).toBe(0xcbf43926);
    expect(crc32(new Uint8Array())).toBe(0);
    expect(crc32(enc.encode('café'))).toBe(crc32(enc.encode('café')));
  });

  it('round-trips entries with UTF-8 names, stored data and matching CRCs', () => {
    const files = [
      { path: 'Notes/hello.md', data: enc.encode('# Hello\n\nwords\n') },
      { path: 'Journal/2026/2026-12-22.md', data: enc.encode('- 09:41 café\n') },
      { path: 'empty.md', data: new Uint8Array() },
    ];
    const zip = buildZip(
      files.map((f) => ({ ...f, mtimeMs: new Date(2026, 11, 22, 9, 41).getTime() })),
    );
    const parsed = readZip(zip);
    expect(parsed.map((p) => p.path)).toEqual(files.map((f) => f.path));
    for (let i = 0; i < files.length; i++) {
      expect(parsed[i].data).toBe(dec.decode(files[i].data));
      expect(parsed[i].method).toBe(0);
      expect(parsed[i].flags & 0x0800).toBe(0x0800);
      expect(parsed[i].crc).toBe(crc32(files[i].data));
    }
  });

  it('handles an empty export and names the file for the day', () => {
    expect(readZip(buildZip([]))).toEqual([]);
    expect(exportName(new Date(2026, 11, 2).getTime())).toBe('inky-letters-2026-12-02.zip');
  });
});
