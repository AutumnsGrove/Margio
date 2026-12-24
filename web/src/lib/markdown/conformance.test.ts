import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { parseNote } from './parse';
import { resolveLink, type LinkFile } from './resolve';

interface ParseCase {
  name: string;
  content: string;
  links: { dst_raw: string; kind: string }[];
  tags: string[];
  aliases: string[];
}
interface ResolveCase {
  name: string;
  src: string;
  raw: string;
  files: LinkFile[];
  want: string;
}
interface Fixture {
  parse: ParseCase[];
  resolve: ResolveCase[];
}

const fixture = JSON.parse(
  readFileSync(resolve(process.cwd(), '../internal/vault/testdata/conformance.json'), 'utf8'),
) as Fixture;

describe('shared markdown parse conformance', () => {
  for (const c of fixture.parse) {
    it(c.name, () => {
      const got = parseNote(c.content);
      expect(got.links).toEqual(c.links);
      expect(got.tags).toEqual(c.tags);
      expect(got.aliases).toEqual(c.aliases);
    });
  }
});

describe('shared link resolution conformance', () => {
  for (const c of fixture.resolve) {
    it(c.name, () => {
      expect(resolveLink(c.src, c.raw, c.files) ?? '').toBe(c.want);
    });
  }
});
