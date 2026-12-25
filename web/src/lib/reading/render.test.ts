// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';

import { renderReading } from './render';

async function render(md: string): Promise<HTMLElement> {
  const html = await renderReading(md);
  const host = document.createElement('div');
  host.innerHTML = html;
  return host;
}

describe('renderReading: the basics', () => {
  it('renders a heading, a paragraph, a list and a table', async () => {
    const el = await render(
      '# Title\n\nSome *text*.\n\n- one\n- two\n\n| a | b |\n|---|---|\n| 1 | 2 |\n',
    );
    expect(el.querySelector('h1')?.textContent).toBe('Title');
    expect(el.querySelector('em')?.textContent).toBe('text');
    expect(el.querySelectorAll('li')).toHaveLength(2);
    expect(el.querySelectorAll('table td')).toHaveLength(2);
  });

  it('escapes raw HTML instead of rendering it (G13)', async () => {
    const el = await render(
      '<script>alert(1)</script>\n\n<img src=x onerror="alert(2)">\n\n<div onclick="x">hi</div>',
    );
    expect(el.querySelector('script')).toBeNull();
    expect(el.querySelector('img')).toBeNull();
    expect(el.querySelector('[onclick]')).toBeNull();
    expect(el.textContent).toContain('<script>alert(1)</script>');
  });

  it('sanitises with DOMPurify as a second layer', async () => {
    let seen = '';
    const html = await renderReading('# Hi', {
      sanitize: (h) => {
        seen = h;
        return h;
      },
    });
    expect(seen).toBe(html);
    expect(html).toContain('<h1>Hi</h1>');
  });

  it('gives external links rel="noopener noreferrer"', async () => {
    const el = await render('[Example](https://example.com/page)');
    const a = el.querySelector('a')!;
    expect(a.getAttribute('href')).toBe('https://example.com/page');
    expect(a.getAttribute('rel')).toBe('noopener noreferrer');
  });

  it('renders footnotes (D34 margin notes)', async () => {
    const el = await render('Text[^1]\n\n[^1]: A margin note.\n');
    expect(el.querySelector('.footnote-ref')).not.toBeNull();
    expect(el.textContent).toContain('A margin note.');
  });

  it('carries the source footnote label on each item, even with gaps or out-of-order refs', async () => {
    const el = await render(
      'Second[^2] then first[^1] and third[^3].\n\n[^1]: one\n[^2]: two\n[^3]: three\n',
    );
    const items = [...el.querySelectorAll('li.footnote-item')];
    expect(items.map((li) => li.getAttribute('data-footnote-label'))).toEqual(['2', '1', '3']);
    const named = await render('Body[^note].\n\n[^note]: named one\n');
    expect(named.querySelector('li.footnote-item')?.getAttribute('data-footnote-label')).toBe(
      'note',
    );
  });

  it('drops a javascript: link', async () => {
    const el = await render('[bad](javascript:alert(1))');
    const a = el.querySelector('a');
    expect(a?.getAttribute('href') ?? '').not.toContain('javascript:');
  });
});

describe('renderReading: wikilinks and embeds', () => {
  it('turns a wikilink into a link to the note', async () => {
    const el = await render('See [[Slow software|the essay]] and [[Slow software#Calm tools]].');
    const links = el.querySelectorAll('a.wikilink');
    expect(links).toHaveLength(2);
    expect(links[0].getAttribute('data-note')).toBe('Slow software');
    expect(links[0].textContent).toBe('the essay');
    expect(links[1].getAttribute('data-note')).toBe('Slow software');
    expect(links[1].textContent).toBe('Slow software');
  });

  it('renders a local image embed as a placeholder figure with its width', async () => {
    const el = await render('![[trail.png|300]]');
    const fig = el.querySelector('figure.embed')!;
    expect(fig.getAttribute('data-embed')).toBe('trail.png');
    expect(fig.getAttribute('data-media')).toBe('image');
    expect(fig.getAttribute('data-width')).toBe('300');
    expect(fig.querySelector('img')).toBeNull();
  });

  it('renders an audio embed as a placeholder figure the shell fills, not a transclusion (S3c)', async () => {
    const el = await render('![[Recording 1.m4a]]');
    const fig = el.querySelector('figure.embed')!;
    expect(fig.getAttribute('data-embed')).toBe('Recording 1.m4a');
    expect(fig.getAttribute('data-media')).toBe('audio');
    expect(fig.querySelector('audio')).toBeNull();
    expect(el.querySelector('a.wikilink')).toBeNull();
  });

  it('tags attachment embeds inside a transclusion with the transcluded note as their source', async () => {
    const html = await renderReading('![[Child]]', {
      resolveEmbed: (target) =>
        target === 'Child'
          ? { path: 'Notes/Child.md', title: 'Child', content: '![[trail.png|200]] ![[voice.m4a]]' }
          : undefined,
    });
    const host = document.createElement('div');
    host.innerHTML = html;
    const figs = host.querySelectorAll('figure.embed');
    expect(figs).toHaveLength(2);
    expect(figs[0].getAttribute('data-source')).toBe('Notes/Child.md');
    expect(figs[1].getAttribute('data-source')).toBe('Notes/Child.md');
  });

  it('renders a note transclusion as a link when no embed resolver is given', async () => {
    const el = await render('![[Slow software]]');
    expect(el.querySelector('a.wikilink')?.getAttribute('data-note')).toBe('Slow software');
  });

  it('renders a note transclusion inline with a header link and cuts cycles (D89)', async () => {
    const notes: Record<string, string> = {
      'Slow software': 'The body of *slow software*.',
      Loop: 'See ![[Loop]].',
    };
    const html = await renderReading('![[Slow software]]', {
      resolveEmbed: (target) =>
        notes[target] === undefined
          ? undefined
          : { path: `${target}.md`, title: target, content: notes[target] },
    });
    const host = document.createElement('div');
    host.innerHTML = html;
    const section = host.querySelector('section.transclude')!;
    expect(section.querySelector('.transclude-head a.wikilink')?.getAttribute('data-note')).toBe(
      'Slow software',
    );
    expect(section.textContent).toContain('The body of');
    expect(section.querySelector('em')?.textContent).toBe('slow software');

    const loop = await renderReading('![[Loop]]', {
      resolveEmbed: (target) =>
        notes[target] === undefined
          ? undefined
          : { path: `${target}.md`, title: target, content: notes[target] },
    });
    const loopHost = document.createElement('div');
    loopHost.innerHTML = loop;
    expect(loopHost.querySelectorAll('section.transclude')).toHaveLength(1);
    expect(loopHost.textContent).toContain('See');
  });

  it('seeds the root path into the cycle guard and tags transcluded links with their source (D89)', async () => {
    const notes: Record<string, string> = {
      'A.md': '![[B]]',
      'B.md': 'B links [[C|see C]].',
      'C.md': 'C body.',
    };
    const resolve = (target: string) => {
      const key = `${target}.md`;
      return notes[key] === undefined
        ? undefined
        : { path: key, title: target, content: notes[key]! };
    };
    const self = await renderReading('![[A]]', { sourcePath: 'A.md', resolveEmbed: resolve });
    const selfHost = document.createElement('div');
    selfHost.innerHTML = self;
    expect(selfHost.querySelectorAll('section.transclude')).toHaveLength(0);
    expect(selfHost.querySelector('a.wikilink')?.getAttribute('data-note')).toBe('A');

    const html = await renderReading('![[B]]', { sourcePath: 'A.md', resolveEmbed: resolve });
    const host = document.createElement('div');
    host.innerHTML = html;
    const section = host.querySelector('section.transclude')!;
    expect(section.getAttribute('data-transclude')).toBe('B.md');
    expect(section.querySelector('.transclude-head a.wikilink')?.getAttribute('data-source')).toBe(
      'A.md',
    );
    const inner = section.querySelector('a.wikilink[data-note="C"]');
    expect(inner?.getAttribute('data-source')).toBe('B.md');

    // Indirect cycle A -> B -> C -> A stops once C has rendered.
    notes['B.md'] = 'B links [[C|see C]] and ![[C]].';
    notes['C.md'] = 'C links ![[A]].';
    const loop = await renderReading('![[B]]', { sourcePath: 'A.md', resolveEmbed: resolve });
    const loopHost = document.createElement('div');
    loopHost.innerHTML = loop;
    expect(loopHost.querySelectorAll('section.transclude')).toHaveLength(2);
    const nested = loopHost.querySelector('section.transclude section.transclude');
    expect(nested?.getAttribute('data-transclude')).toBe('C.md');
    expect(nested?.querySelector('a.wikilink[data-note="A"]')).not.toBeNull();
  });

  it('renders a dangling transclusion as a create link and an unheld body as a card', async () => {
    const missing = await renderReading('![[Missing note]]', {
      resolveEmbed: () => undefined,
    });
    const host = document.createElement('div');
    host.innerHTML = missing;
    const dangling = host.querySelector('a.wikilink.dangling');
    expect(dangling?.getAttribute('data-note')).toBe('Missing note');

    const unheld = await renderReading('![[Slow software]]', {
      resolveEmbed: () => ({ path: 'Slow software.md', title: 'Slow software', content: null }),
    });
    host.innerHTML = unheld;
    expect(host.querySelector('section.transclude.unavailable')?.textContent).toContain(
      'Not on this device yet.',
    );
  });

  it('does not touch wikilinks inside code', async () => {
    const el = await render('`[[Not a link]]`\n\n```\n[[Not a link]]\n```\n');
    expect(el.querySelector('a.wikilink')).toBeNull();
  });
});

describe('renderReading: remote images (G13, D65)', () => {
  it('never gives a remote image a src: it is a button naming the host', async () => {
    const el = await render('![alt words](https://tracker.example/pixel.png)');
    expect(el.querySelector('img')).toBeNull();
    const box = el.querySelector('.rimg')!;
    expect(box.getAttribute('data-src')).toBe('https://tracker.example/pixel.png');
    expect(box.getAttribute('data-host')).toBe('tracker.example');
    expect(box.querySelector('button')?.textContent).toBe('Load image from tracker.example');
  });

  it('renders each remote image as its own button (one tap each)', async () => {
    const el = await render('![a](https://a.example/1.png)\n\n![b](https://b.example/2.png)\n');
    expect(el.querySelectorAll('.rimg button')).toHaveLength(2);
  });

  it('blocks a protocol-relative remote image too, it never gets a src', async () => {
    const el = await render('![x](//tracker.example/p.png)');
    expect(el.querySelector('img')).toBeNull();
    expect(el.querySelector('.rimg')?.getAttribute('data-host')).toBe('tracker.example');
  });

  it('blocks the single-slash off-origin spellings too', async () => {
    for (const src of [
      'https:/tracker.example/p.png',
      'https:tracker.example/p.png',
      '///tracker.example/p.png',
    ]) {
      const el2 = await render(`![x](${src})`);
      expect(el2.querySelector('img'), src).toBeNull();
      expect(el2.querySelector('.rimg')?.getAttribute('data-host'), src).toBe('tracker.example');
    }
  });

  it('leaves a local image as a plain img', async () => {
    const el = await render('![alt](/api/blobs/abc)');
    expect(el.querySelector('img')?.getAttribute('src')).toBe('/api/blobs/abc');
  });
});

describe('renderReading: extras', () => {
  it('renders ==highlights== as mark', async () => {
    const el = await render('a ==lit== b');
    expect(el.querySelector('mark')?.textContent).toBe('lit');
  });

  it('renders math inline and block with KaTeX and trust false', async () => {
    const el = await render('Euler $e^{i\\pi}=-1$ here.\n\n$$\n\\frac{a}{b}\n$$\n');
    expect(el.querySelectorAll('.katex').length).toBeGreaterThanOrEqual(2);
    const el2 = document.createElement('div');
    el2.innerHTML = await renderReading('$\\href{javascript:alert(1)}{x}$');
    expect(el2.querySelector('a')).toBeNull();
  });

  it('renders a callout with its title', async () => {
    const el = await render('> [!tip] A gentle tip\n> Body of the tip.\n');
    const box = el.querySelector('.callout.callout-tip')!;
    expect(box).not.toBeNull();
    expect(box.querySelector('.callout-title')?.textContent).toBe('A gentle tip');
    expect(box.textContent).toContain('Body of the tip.');
  });

  it('leaves a plain blockquote alone', async () => {
    const el = await render('> just a quote\n');
    expect(el.querySelector('blockquote')).not.toBeNull();
    expect(el.querySelector('.callout')).toBeNull();
  });

  it('renders task items as checkboxes carrying the source line', async () => {
    const el = await render('intro\n\n- [ ] one thing\n- [x] done thing\n');
    const boxes = el.querySelectorAll<HTMLInputElement>('input.task-box');
    expect(boxes).toHaveLength(2);
    expect(boxes[0].checked).toBe(false);
    expect(boxes[1].checked).toBe(true);
    expect(Number(boxes[0].getAttribute('data-task-line'))).toBe(2);
    expect(Number(boxes[1].getAttribute('data-task-line'))).toBe(3);
    expect(el.textContent).not.toContain('[ ]');
  });

  it('numbers task checkboxes by the line in the whole note, frontmatter included', async () => {
    const el = await render('---\ntags: [x]\n---\n\nintro\n\n- [ ] one\n');
    const box = el.querySelector<HTMLInputElement>('input.task-box')!;
    // Lines: 0 ---, 1 tags, 2 ---, 3 blank, 4 intro, 5 blank, 6 task.
    expect(box.getAttribute('data-task-line')).toBe('6');
  });

  it('renders a mermaid fence as an unhighlighted pre.mermaid for the shell to draw', async () => {
    const el = await render('```mermaid\ngraph TD; A-->B;\n```\n');
    const pre = el.querySelector('pre.mermaid')!;
    expect(pre.textContent).toContain('graph TD');
    expect(pre.querySelector('span')).toBeNull();
  });

  it('highlights a known fence language and escapes an unknown one', async () => {
    const el = await render('```js\nconst x = 1;\n```\n\n```nope-lang\n<b>hi</b>\n```\n');
    expect(el.querySelector('pre.code code')?.querySelector('span')?.className).toMatch(/tok-/);
    const unknown = el.querySelectorAll('pre.code code')[1];
    expect(unknown.textContent?.trim()).toBe('<b>hi</b>');
    expect(unknown.querySelector('b')).toBeNull();
  });

  it('renders frontmatter as a properties list, not as body text', async () => {
    const el = await render('---\ntitle: Slow software\ntags: [writing, tools]\n---\n\nBody.\n');
    const rows = el.querySelectorAll('.props .prop');
    expect(rows).toHaveLength(2);
    expect(rows[0].querySelector('dt')?.textContent).toBe('title');
    expect(rows[1].querySelector('dd')?.textContent).toBe('writing, tools');
    expect(el.textContent).not.toContain('title:');
    expect(el.querySelector('p')?.textContent).toBe('Body.');
  });

  it('escapes a malformed frontmatter block rather than treating it as properties', async () => {
    const el = await render('---\ntitle: x\nno closing\n');
    expect(el.querySelector('.props')).toBeNull();
  });

  it('renders a trailing unclosed fence as code, never an error', async () => {
    const el = await render('```\nlet a = 1\n\nstill code');
    expect(el.querySelector('pre.code')?.textContent).toContain('still code');
  });
});
