/** Grouping for the drawer's Folders tab: one row per folder, its notes under it (D96). */
import { folderOf, titleOf } from './paths';

/** The display name of the vault root, which has the empty path. */
export const TOP_LEVEL = '(top level)';

export type FolderGroup = { path: string; label: string; depth: number; notes: string[] };

/** A folder's visible name: the root reads `(top level)`, every other folder is its path. */
export function folderLabel(path: string): string {
  return path === '' ? TOP_LEVEL : path;
}

/** The capture sheet's crumb for a folder path: the root reads `(top level)`, nested paths get spaces. */
export function folderCrumb(path: string): string {
  return path === '' ? TOP_LEVEL : path.split('/').join(' / ');
}

/**
 * Groups note paths by their folder, keyed by the real folder path (`''` for the vault root). The root
 * row comes first, the other folders sort by name, each folder's notes sort by title, and a nested folder
 * (`Journal/2026`) carries its depth for indent.
 */
export function folderGroups(notes: readonly { path: string }[]): FolderGroup[] {
  const byFolder = new Map<string, string[]>();
  for (const n of notes) {
    const path = folderOf(n.path);
    const list = byFolder.get(path);
    if (list) list.push(n.path);
    else byFolder.set(path, [n.path]);
  }
  return [...byFolder.entries()]
    .sort(([a], [b]) => {
      if (a === '' || b === '') return a === b ? 0 : a === '' ? -1 : 1;
      return a.localeCompare(b);
    })
    .map(([path, paths]) => ({
      path,
      label: folderLabel(path),
      depth: path === '' ? 0 : path.split('/').length - 1,
      notes: paths.slice().sort((a, b) => titleOf(a).localeCompare(titleOf(b))),
    }));
}

/** The left padding in px for a folder row or one of its notes: 12 px at the root, 18 px per level. */
export function folderIndent(depth: number): number {
  return 12 + depth * 18;
}
