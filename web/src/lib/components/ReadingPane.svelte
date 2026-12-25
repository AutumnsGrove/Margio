<script lang="ts">
  import { fillEmbed } from '../attachments';
  import { renderReading } from '../reading/render';
  import type { InkSession } from '../app/session.svelte';

  let { session }: { session: InkSession } = $props();
  let host: HTMLDivElement;
  let html = $state('');

  // Render (async: lazily loaded code grammars and `![[Note]]` transclusions) and draw Mermaid after the
  // HTML lands. Creating a missing note refreshes session.notes and rerenders a dangling transclusion.
  $effect(() => {
    const content = session.content;
    const sourcePath = session.currentPath;
    void session.notes.length;
    let cancelled = false;
    void renderReading(content, {
      sourcePath: sourcePath ?? undefined,
      resolveEmbed: (target, parentPath) =>
        session.embedNote(target, parentPath ?? sourcePath ?? undefined),
    }).then((out) => {
      if (cancelled) return;
      html = out;
    });
    return () => {
      cancelled = true;
    };
  });

  $effect(() => {
    if (!host || !html) return;
    void session.notes;
    // Dangling wikilinks are visibly marked and create their note on tap (D89).
    const links = Array.from(host.querySelectorAll<HTMLAnchorElement>('a.wikilink[data-note]'));
    for (const link of links) {
      const target = link.dataset.note ?? '';
      const source = link.dataset.source ?? session.currentPath ?? '';
      const dangling = session.isDanglingTarget(target, source);
      link.classList.toggle('dangling', dangling);
      if (dangling) link.setAttribute('title', `Create "${target}"`);
      else link.removeAttribute('title');
    }
    // One Remove control per margin note; the shell renumbers the rest (D65).
    for (const item of host.querySelectorAll<HTMLLIElement>('li.footnote-item')) {
      if (item.querySelector('.fn-remove')) continue;
      // The source label (not the rendered fnN sequence) is what the edit must match.
      const label = item.dataset.footnoteLabel;
      if (!label) continue;
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'fn-remove';
      button.dataset.removeFootnote = label;
      button.textContent = `Remove margin note ${label}`;
      item.append(button);
    }
    for (const pre of host.querySelectorAll('pre.mermaid')) {
      const code = pre.textContent ?? '';
      pre.classList.add('mermaid-block');
      void import('mermaid').then(async ({ default: mermaid }) => {
        mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: 'dark' });
        try {
          const { svg } = await mermaid.render(
            `ink-read-${Math.random().toString(36).slice(2)}`,
            code,
          );
          pre.innerHTML = svg;
          const drawn = pre.querySelector('svg');
          if (drawn) {
            drawn.setAttribute('role', 'img');
            drawn.setAttribute('aria-label', 'Mermaid diagram');
          }
        } catch {
          pre.textContent = 'Mermaid diagram could not be drawn';
        }
      });
    }
    // Attachment embeds (S3c, D101): images and audio load on demand from the replica; the figure keeps
    // its name until the bytes are at hand, or names why they are not.
    const sourcePath = session.currentPath ?? '';
    for (const fig of Array.from(host.querySelectorAll<HTMLElement>('figure.embed[data-embed]'))) {
      if (fig.dataset.loadState) continue;
      fig.dataset.loadState = 'loading';
      const target = fig.dataset.embed ?? '';
      void session
        .loadAttachment(target, fig.dataset.source ?? sourcePath)
        .then((att) => fillEmbed(fig, target, att))
        .catch(() => fillEmbed(fig, target, null));
    }
  });

  $effect(() => {
    const jump = session.headingJump;
    if (!jump || !host || !html) return;
    const wanted = jump.heading.toLowerCase();
    const found = Array.from(host.querySelectorAll<HTMLElement>('h1,h2,h3,h4,h5,h6')).find(
      (h) => (h.textContent ?? '').trim().toLowerCase() === wanted,
    );
    if (found) found.scrollIntoView({ block: 'start' });
  });

  function onClick(event: MouseEvent): void {
    const el = event.target as HTMLElement;
    const note = el.closest<HTMLElement>('[data-note]');
    if (note) {
      event.preventDefault();
      void session.openTarget(
        note.dataset.note ?? '',
        note.dataset.heading ?? undefined,
        note.dataset.source ?? undefined,
      );
      return;
    }
    const remove = el.closest<HTMLElement>('[data-remove-footnote]');
    if (remove) {
      void session.removeMarginNote(remove.dataset.removeFootnote ?? '');
      return;
    }
    const load = el.closest<HTMLElement>('.rimg-load');
    if (load) {
      const box = load.closest<HTMLElement>('.rimg');
      const src = box?.dataset.src;
      if (box && src) {
        const img = document.createElement('img');
        img.src = src;
        img.alt = box.querySelector('.rimg-alt')?.textContent ?? '';
        img.referrerPolicy = 'no-referrer';
        box.replaceChildren(img);
      }
    }
  }

  function onChange(event: Event): void {
    const box = event.target as HTMLInputElement;
    if (!box.classList.contains('task-box')) return;
    const line = Number(box.dataset.taskLine ?? '-1');
    if (line < 0) return;
    const lines = session.content.split('\n');
    const current = lines[line];
    if (current === undefined) return;
    lines[line] = current.replace(
      /^(\s*(?:[-*+]\s+)?)\[([ xX])\]/,
      (_m, pre: string) => `${pre}[${box.checked ? 'x' : ' '}]`,
    );
    session.onEdit(lines.join('\n'));
  }
</script>

<!-- The rendered note is one delegated click/change target: links open notes, Load buttons fetch images and
     task boxes flip their source line. The events are on the container, not on interactive elements. -->
<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
<div
  class="reading"
  bind:this={host}
  role="article"
  aria-label="Reading mode"
  onclick={onClick}
  onchange={onChange}
>
  <!-- eslint-disable-next-line svelte/no-at-html-tags -- renderReading sanitises with DOMPurify (G13) -->
  {@html html}
</div>
