/**
 * Attachment embeds (S3c, D101): the shape the session loader returns and the one DOM fill step Reading
 * mode and the live-preview editor both use for a placeholder `figure.embed[data-embed]`.
 *
 * The figure keeps the attachment's name visible until its bytes are at hand, then shows the image
 * inline (honoring `|300`) or an audio player with native controls (`preload="none"`: the bytes were
 * already fetched into the replica on demand, playback stays local).
 */
export interface LoadedAttachment {
  path: string;
  mediaType: string;
  /** Object URL for the blob, or null when the bytes are neither in the replica nor fetchable. */
  url: string | null;
}

export type AttachmentLoader = (target: string) => Promise<LoadedAttachment | null>;

export function fillEmbed(fig: HTMLElement, target: string, att: LoadedAttachment | null): void {
  if (!att || att.url === null) {
    fig.dataset.loadState = 'missing';
    const note = document.createElement('span');
    note.className = 'embed-missing';
    note.textContent = att === null ? 'not available' : 'not on this device';
    fig.append(note);
    return;
  }
  if (att.mediaType.startsWith('audio/')) {
    const audio = document.createElement('audio');
    audio.controls = true;
    audio.preload = 'none';
    audio.src = att.url;
    audio.setAttribute('aria-label', `Audio: ${target}`);
    fig.append(audio);
  } else {
    const img = document.createElement('img');
    img.src = att.url;
    img.alt = target;
    img.loading = 'lazy';
    const width = Number(fig.dataset.width ?? '');
    if (Number.isFinite(width) && width > 0) img.style.width = `${width}px`;
    fig.append(img);
  }
  fig.dataset.loadState = 'ready';
  const caption = fig.querySelector('figcaption');
  if (caption) caption.hidden = true;
}
