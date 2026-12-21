/**
 * The capture sheet's pure half (D22, D74, D75): the titles and paths a capture produces, the `- HH:MM`
 * lines it appends, and reading those lines back for the Today screen. No DOM, no Svelte, no clock: the
 * caller passes the home-zone time and the vault's existing paths.
 */
import { parseFrontmatter } from '../frontmatter';
import { foldPath } from './paths';
import { addTag, FLEETING_TAG } from './tags';

export type CaptureDest = 'note' | 'fleeting' | 'today';

export const CAPTURE_DESTS: { id: CaptureDest; label: string }[] = [
  { id: 'note', label: 'New note' },
  { id: 'fleeting', label: 'Fleeting' },
  { id: 'today', label: 'Today' },
];

export function isCaptureDest(value: string | null): value is CaptureDest {
  return value === 'note' || value === 'fleeting' || value === 'today';
}

/** One captured thought as a journal line: `- HH:MM first`, continuation lines indented two spaces. */
export function captureEntry(text: string, time: string): string {
  const lines = text.replace(/\r\n/g, '\n').trim().split('\n');
  const [first, ...rest] = lines;
  const out = [`- ${time} ${(first ?? '').trim()}`];
  for (const line of rest) out.push(line.trim() === '' ? '' : `  ${line.trimEnd()}`);
  return out.join('\n') + '\n';
}

/** The also-log line for a new or fleeting note (D22, D75). */
export function logEntry(title: string, time: string): string {
  return `- ${time} Captured [[${title}]]\n`;
}

/**
 * The separator rule for `note.append` (D56 appends verbatim): a leading newline only when the existing
 * head is non-empty and does not already end with one.
 */
export function appendBlock(existing: string | null, entry: string): string {
  if (existing !== null && existing.length > 0 && !existing.endsWith('\n')) return `\n${entry}`;
  return entry;
}

/** A new note's body from the capture text. */
export function captureBody(text: string): string {
  return `${text.replace(/\r\n/g, '\n').trim()}\n`;
}

/** A fleeting note's body: frontmatter with the `fleeting` tag above the words. */
export function fleetingBody(text: string): string {
  return addTag(`\n${captureBody(text)}`, FLEETING_TAG);
}

/** Pull the `- HH:MM text` entries back out of a daily note for the Captured today card. */
export function parseCaptureEntries(content: string): { time: string; text: string }[] {
  const fm = parseFrontmatter(content);
  const body = content.slice(fm.bodyStart).replace(/\r\n/g, '\n');
  const out: { time: string; text: string }[] = [];
  let current: { time: string; parts: string[] } | null = null;
  let pendingBlank = false;
  const flush = (): void => {
    if (current) out.push({ time: current.time, text: current.parts.join(' ') });
    current = null;
    pendingBlank = false;
  };
  for (const line of body.split('\n')) {
    const m = /^- (\d{2}:\d{2}) (.*)$/.exec(line);
    if (m) {
      flush();
      current = { time: m[1], parts: [m[2].trim()] };
      continue;
    }
    if (current && line === '') {
      pendingBlank = true;
      continue;
    }
    if (current && line.startsWith('  ')) {
      if (pendingBlank) {
        current.parts.push('');
        pendingBlank = false;
      }
      current.parts.push(line.trim());
      continue;
    }
    flush();
  }
  flush();
  return out;
}

/**
 * The title a capture gets when the title field is blank: the first line with markdown markers and any
 * list prefix stripped, first six words, slashes turned into dashes, "Untitled" when nothing is left.
 */
export function deriveTitle(text: string): string {
  const first = text.replace(/\r\n/g, '\n').split('\n')[0] ?? '';
  let line = first.trim();
  line = line.replace(/^[-*+]\s+(?:\[[ xX]\]\s*)?/, '');
  line = line.replace(/^#{1,6}\s+/, '');
  line = line.replace(/^>\s*/, '');
  line = line.replace(/[#*>[\]`=^]/g, '');
  line = line.replace(/[\\/]/g, '-');
  line = line.replace(/[\u0000-\u001f\u007f]/g, ' ');
  line = line.replace(/\s+/g, ' ').trim();
  const words = line.split(' ').filter(Boolean).slice(0, 6).join(' ').slice(0, 120).trim();
  if (words === '' || words === '.' || words === '..' || !/[\p{L}\p{N}]/u.test(words)) {
    return 'Untitled';
  }
  return words;
}

export interface CaptureTargetInput {
  titleInput: string;
  text: string;
  folder: string;
  existingPaths: string[];
}

export type CaptureTargetResult =
  { ok: true; path: string; title: string } | { ok: false; error: string };

const BAD_SEGMENT = /[\\\u0000-\u001f\u007f]/;

function segmentProblem(seg: string): boolean {
  return seg === '' || seg === '.' || seg === '..' || BAD_SEGMENT.test(seg);
}

/**
 * The vault path and title for a capture (D74, D75). A typed title containing `/` is a folder path and
 * overrides the picker folder; a blank title is derived from the text inside the picker folder. A path
 * already in use gets ` 2`, ` 3` appended to the title.
 */
export function captureTarget(input: CaptureTargetInput): CaptureTargetResult {
  const raw = input.titleInput.normalize('NFC').trim();
  let folder = input.folder
    .normalize('NFC')
    .trim()
    .replace(/^\/+|\/+$/g, '');
  let title: string;
  if (raw !== '') {
    let t = raw;
    if (t.toLowerCase().endsWith('.md')) t = t.slice(0, -3).trim();
    const segs = t.split('/').map((s) => s.trim());
    if (segs.some((s) => s === '')) return { ok: false, error: 'A note needs a title.' };
    if (segs.length > 1) {
      folder = segs.slice(0, -1).join('/');
      title = segs[segs.length - 1];
    } else {
      title = segs[0];
    }
  } else {
    title = deriveTitle(input.text);
  }
  const folderSegs = folder === '' ? [] : folder.split('/').map((s) => s.trim());
  if (folderSegs.some(segmentProblem)) return { ok: false, error: 'That title cannot be used.' };
  if (
    title === '' ||
    title === '.' ||
    title === '..' ||
    BAD_SEGMENT.test(title) ||
    title.includes('/')
  ) {
    return { ok: false, error: 'That title cannot be used.' };
  }
  const taken = new Set(input.existingPaths.map((p) => foldPath(p)));
  const prefix = folder === '' ? '' : `${folder}/`;
  let candidateTitle = title;
  let candidatePath = `${prefix}${candidateTitle}.md`;
  let n = 1;
  while (taken.has(foldPath(candidatePath))) {
    n++;
    if (n > 1000) return { ok: false, error: 'That title is too long.' };
    candidateTitle = `${title} ${n}`;
    candidatePath = `${prefix}${candidateTitle}.md`;
  }
  if (new TextEncoder().encode(candidatePath).length > 512) {
    return { ok: false, error: 'That title is too long.' };
  }
  return { ok: true, path: candidatePath, title: candidateTitle };
}
