// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';

import { fillEmbed } from './attachments';

function placeholder(width: number | null, media: 'image' | 'audio'): HTMLElement {
  const fig = document.createElement('figure');
  fig.className = 'embed';
  fig.dataset.embed = 'trail.png';
  fig.dataset.media = media;
  if (width) fig.dataset.width = String(width);
  const cap = document.createElement('figcaption');
  cap.textContent = 'trail.png';
  fig.append(cap);
  return fig;
}

describe('fillEmbed (S3c)', () => {
  it('draws an image inline, honoring the width from the pipe', () => {
    const fig = placeholder(240, 'image');
    fillEmbed(fig, 'trail.png', {
      path: 'Journal/2024/trail.png',
      mediaType: 'image/png',
      url: 'blob:trail',
    });
    const img = fig.querySelector('img')!;
    expect(img.getAttribute('src')).toBe('blob:trail');
    expect(img.getAttribute('alt')).toBe('trail.png');
    expect(img.style.width).toBe('240px');
    expect(fig.dataset.loadState).toBe('ready');
    expect(fig.querySelector('figcaption')!.hidden).toBe(true);
  });

  it('draws an audio player with native controls and an accessible name', () => {
    const fig = placeholder(null, 'audio');
    fillEmbed(fig, 'Recording 1.m4a', {
      path: 'Journal/2024/Recording 1.m4a',
      mediaType: 'audio/mp4',
      url: 'blob:voice',
    });
    const audio = fig.querySelector('audio')!;
    expect(audio.controls).toBe(true);
    expect(audio.getAttribute('preload')).toBe('none');
    expect(audio.getAttribute('src')).toBe('blob:voice');
    expect(audio.getAttribute('aria-label')).toBe('Audio: Recording 1.m4a');
    expect(fig.querySelector('img')).toBeNull();
  });

  it('names a target with no attachment and bytes that are not on this device', () => {
    const missing = placeholder(null, 'image');
    fillEmbed(missing, 'trail.png', null);
    expect(missing.dataset.loadState).toBe('missing');
    expect(missing.querySelector('.embed-missing')!.textContent).toBe('not available');
    const offline = placeholder(null, 'image');
    fillEmbed(offline, 'trail.png', {
      path: 'Journal/trail.png',
      mediaType: 'image/png',
      url: null,
    });
    expect(offline.querySelector('.embed-missing')!.textContent).toBe('not on this device');
  });
});
