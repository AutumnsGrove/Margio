/**
 * Tags on the device: reading the tags a note carries (frontmatter `tags:` plus inline `#tag`), and the
 * D35-safe add/remove used by capture and the slip box. Only the `tags` property is rewritten; every other
 * frontmatter key and the body stay byte-for-byte (frontmatter.ts rewrites one property's lines).
 */
import { parseFrontmatter, removeProperty, setProperty } from '../frontmatter';
import { scanTags } from '../markdown/links';

export const FLEETING_TAG = 'fleeting';

function normalizeTag(raw: string): string {
  return raw
    .trim()
    .replace(/^#/, '')
    .replace(/[-/]+$/, '')
    .toLowerCase();
}

function frontmatterTags(content: string): string[] {
  const fm = parseFrontmatter(content);
  const prop = fm.properties.find((p) => p.key.toLowerCase() === 'tags');
  if (!prop) return [];
  const items = prop.list ? prop.items : [prop.value];
  return items.map(normalizeTag).filter(Boolean);
}

/** Every tag on a note: frontmatter tags and inline tags, lowered and deduplicated. */
export function noteTags(content: string): string[] {
  const out = new Set<string>();
  for (const t of frontmatterTags(content)) out.add(t);
  const fm = parseFrontmatter(content);
  for (const t of scanTags(content.slice(fm.bodyStart))) out.add(normalizeTag(t));
  return [...out].filter(Boolean);
}

/** Adds a tag to the frontmatter `tags` list, creating the block when needed; no-op when present. */
export function addTag(content: string, tag: string): string {
  const want = normalizeTag(tag);
  if (!want) return content;
  const have = frontmatterTags(content);
  if (have.includes(want)) return content;
  return setProperty(content, 'tags', [...have, want]);
}

/** Removes a tag from the frontmatter `tags` list; drops the key when it empties; no-op when absent. */
export function removeTag(content: string, tag: string): string {
  const want = normalizeTag(tag);
  const have = frontmatterTags(content);
  if (!want || !have.includes(want)) return content;
  const rest = have.filter((t) => t !== want);
  if (rest.length === 0) return removeProperty(content, 'tags');
  return setProperty(content, 'tags', rest);
}

/** True when the note belongs in the slip box (D22, D75). */
export function isFleeting(tags: string[]): boolean {
  return tags.some((t) => normalizeTag(t) === FLEETING_TAG);
}
