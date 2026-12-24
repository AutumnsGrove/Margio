/**
 * Link target resolution over a list of live vault files (D10, D89): the TS twin of
 * internal/vault/resolve.go's LinkResolver, shared by the device link index, the picker's dangling check,
 * and both parsers' conformance fixtures.
 *
 * - a path in the target (contains `/`) matches that path exactly, with or without `.md`, case-folded;
 * - a bare name matches basenames first (with or without `.md`, case-folded);
 * - with no basename match it matches frontmatter aliases of live notes;
 * - ties prefer the exact root path, then the source's own folder, then the shorter path, then
 *   lexicographic order; an alias tie skips the exact-root rule.
 */

export interface LinkFile {
  path: string;
  kind?: string;
  aliases?: string[];
}

function fold(s: string): string {
  return s.normalize('NFC').toLowerCase();
}

function folder(path: string): string {
  const at = path.lastIndexOf('/');
  return at < 0 ? '' : path.slice(0, at);
}

function basename(path: string): string {
  const at = path.lastIndexOf('/');
  return at < 0 ? path : path.slice(at + 1);
}

function appendUnique(list: string[] | undefined, path: string): string[] {
  if (!list) return [path];
  if (list.includes(path)) return list;
  list.push(path);
  return list;
}

function betterPath(
  srcPath: string,
  target1: string,
  target2: string,
  a: string,
  b: string,
): boolean {
  const exact = (p: string) => {
    const f = fold(p);
    return f === target1 || f === target2;
  };
  if (exact(a) !== exact(b)) return exact(a);
  if (folder(a) !== folder(b)) return folder(a) === folder(srcPath);
  if (a.length !== b.length) return a.length < b.length;
  return a < b;
}

function betterAlias(srcPath: string, a: string, b: string): boolean {
  if (folder(a) !== folder(b)) return folder(a) === folder(srcPath);
  if (a.length !== b.length) return a.length < b.length;
  return a < b;
}

function collect(a: string[] | undefined, b: string[] | undefined): string[] {
  if (!a && !b) return [];
  const out: string[] = [];
  for (const p of a ?? []) appendUnique(out, p);
  for (const p of b ?? []) appendUnique(out, p);
  return out;
}

export interface LinkResolver {
  /** Resolves one raw target from srcPath, or undefined when dangling. */
  resolve(srcPath: string, raw: string): string | undefined;
}

export function createLinkResolver(files: readonly LinkFile[]): LinkResolver {
  const byPath = new Map<string, string>();
  const byBasename = new Map<string, string[]>();
  const byAlias = new Map<string, string[]>();
  for (const f of files) {
    const fFold = fold(f.path);
    if (!byPath.has(fFold)) byPath.set(fFold, f.path);
    const base = fold(basename(f.path));
    byBasename.set(base, appendUnique(byBasename.get(base), f.path));
    for (const alias of f.aliases ?? []) {
      const af = fold(alias);
      if (af === '') continue;
      byAlias.set(af, appendUnique(byAlias.get(af), f.path));
    }
  }
  return {
    resolve(srcPath, raw) {
      const target1 = fold(raw.trim());
      if (target1 === '') return undefined;
      const target2 = `${target1}.md`;
      if (target1.includes('/')) return byPath.get(target1) ?? byPath.get(target2);
      const baseMatches = collect(byBasename.get(target1), byBasename.get(target2));
      if (baseMatches.length > 0) {
        let best = baseMatches[0];
        for (const c of baseMatches.slice(1)) {
          if (betterPath(srcPath, target1, target2, c, best)) best = c;
        }
        return best;
      }
      const aliasMatches = collect(byAlias.get(target1), byAlias.get(target2));
      if (aliasMatches.length === 0) return undefined;
      let best = aliasMatches[0];
      for (const c of aliasMatches.slice(1)) {
        if (betterAlias(srcPath, c, best)) best = c;
      }
      return best;
    },
  };
}

/** Resolves one raw link target against a snapshot of live files. */
export function resolveLink(
  srcPath: string,
  raw: string,
  files: readonly LinkFile[],
): string | undefined {
  return createLinkResolver(files).resolve(srcPath, raw);
}
