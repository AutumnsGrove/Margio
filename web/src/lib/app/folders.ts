/** Grouping for the drawer's Folders tab: one row per folder, its notes under it (D96). */
import { folderOf, titleOf } from './paths';

export type FolderGroup = { name: string; depth: number; notes: string[] };

export const TOP_LEVEL = '(top level)';

/**
 * Groups note paths by their folder. The root row comes first, the other folders sort by name, each
 * folder's notes sort by title, and a nested folder (`Journal/2026`) carries its depth for indent.
 */
export function folderGroups(notes: readonly { path: string }[]): FolderGroup[] {
  const byFolder = new Map<string, string[]>();
  for (const n of notes) {
    const name = folderOf(n.path) || TOP_LEVEL;
    const list = byFolder.get(name);
    if (list) list.push(n.path);
    else byFolder.set(name, [n.path]);
  }
  return [...byFolder.entries()]
    .sort(([a], [b]) => {
      if (a === TOP_LEVEL || b === TOP_LEVEL) return a === b ? 0 : a === TOP_LEVEL ? -1 : 1;
      return a.localeCompare(b);
    })
    .map(([name, paths]) => ({
      name,
      depth: name === TOP_LEVEL ? 0 : name.split('/').length - 1,
      notes: paths.slice().sort((a, b) => titleOf(a).localeCompare(titleOf(b))),
    }));
}

/** The left padding in px for a folder row or one of its notes: 12 px at the root, 18 px per level. */
export function folderIndent(depth: number): number {
  return 12 + depth * 18;
}
