/** The drawer's Folders tab: a tree of folders, each row opening its notes and subfolders (D96, D103). */
import { folderOf, titleOf } from './paths';

/** The display name of the vault root, which has the empty path. */
export const TOP_LEVEL = '(top level)';

export type FolderNode = {
  path: string;
  /** The row's visible name: its last path segment, or `(top level)` for the vault root. */
  name: string;
  depth: number;
  /** Notes directly in this folder, sorted by title. */
  notes: string[];
  /** Folders directly below this one, sorted by name. */
  children: FolderNode[];
  /** Every note in this folder and its descendants. */
  count: number;
};

/** A folder's visible row name: the root reads `(top level)`, every other folder its last segment. */
export function folderName(path: string): string {
  if (path === '') return TOP_LEVEL;
  return path.slice(path.lastIndexOf('/') + 1);
}

/** A folder's full path: the root reads `(top level)`, every other folder is its path. */
export function folderLabel(path: string): string {
  return path === '' ? TOP_LEVEL : path;
}

/** The capture sheet's crumb for a folder path: the root reads `(top level)`, nested paths get spaces. */
export function folderCrumb(path: string): string {
  return path === '' ? TOP_LEVEL : path.split('/').join(' / ');
}

type MutableNode = Omit<FolderNode, 'children' | 'count'> & {
  children: Map<string, MutableNode>;
  count: number;
};

/** Makes sure every folder on the path exists, so a parent with no notes still gets its own row. */
function ensure(root: Map<string, MutableNode>, path: string): MutableNode {
  const existing = root.get(path);
  if (existing) return existing;
  const node: MutableNode = {
    path,
    name: folderName(path),
    depth: path === '' ? 0 : path.split('/').length - 1,
    notes: [],
    children: new Map(),
    count: 0,
  };
  if (path !== '') {
    const at = path.lastIndexOf('/');
    const parent = at < 0 ? '' : path.slice(0, at);
    if (parent !== '') ensure(root, parent).children.set(path, node);
  }
  root.set(path, node);
  return node;
}

function finish(node: MutableNode): FolderNode {
  const children = [...node.children.values()]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map(finish);
  const count = node.notes.length + children.reduce((sum, child) => sum + child.count, 0);
  return {
    path: node.path,
    name: node.name,
    depth: node.depth,
    notes: node.notes.slice().sort((a, b) => titleOf(a).localeCompare(titleOf(b))),
    children,
    count,
  };
}

/**
 * Builds the folder tree from note paths. Top-level folders are sorted by name, each folder's children
 * sort by name and its own notes by title; a folder that only exists as an ancestor of a note still gets
 * a row. The root row (`''`) comes first when root notes exist and stays separate from a real folder
 * named `(top level)`.
 */
export function folderTree(notes: readonly { path: string }[]): FolderNode[] {
  const nodes = new Map<string, MutableNode>();
  for (const n of notes) {
    const path = folderOf(n.path);
    ensure(nodes, path).notes.push(n.path);
  }
  const top: MutableNode[] = [];
  for (const node of nodes.values()) {
    if (node.path === '') top.push(node);
    else if (!node.path.includes('/')) top.push(node);
  }
  return [
    ...top.filter((n) => n.path === ''),
    ...top.filter((n) => n.path !== '').sort((a, b) => a.name.localeCompare(b.name)),
  ].map(finish);
}

/** The left padding in px for a folder row or one of its notes: 12 px at the root, 18 px per level. */
export function folderIndent(depth: number): number {
  return 12 + depth * 18;
}
