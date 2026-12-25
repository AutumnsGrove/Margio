import { describe, expect, it } from 'vitest';

import { isRemoteImage, parseWikiInner, remoteImageHost, scanTags, scanWikiLinks } from './links';

describe('scanWikiLinks', () => {
  it('finds a plain wikilink', () => {
    const [l] = scanWikiLinks('see [[Slow software]] now');
    expect(l).toMatchObject({
      target: 'Slow software',
      display: 'Slow software',
      embed: false,
      image: false,
      start: 4,
      end: 21,
    });
  });

  it('keeps the display text after a pipe', () => {
    const [l] = scanWikiLinks('[[Projects/ink|the ink project]]');
    expect(l.target).toBe('Projects/ink');
    expect(l.display).toBe('the ink project');
  });

  it('splits a heading anchor from the note', () => {
    const [l] = scanWikiLinks('[[Slow software#Calm tools|x]]');
    expect(l.target).toBe('Slow software');
    expect(l.heading).toBe('Calm tools');
    expect(l.display).toBe('x');
    const [plain] = scanWikiLinks('[[Slow software#Calm tools]]');
    expect(plain.display).toBe('Slow software');
  });

  it('keeps a block ref as text (not implemented in v1)', () => {
    const [l] = scanWikiLinks('[[Note^abc]]');
    expect(l.target).toBe('Note');
    expect(l.block).toBe('abc');
  });

  it('reads embed width and marks images', () => {
    const [l] = scanWikiLinks('![[trail.png|300]]');
    expect(l).toMatchObject({ embed: true, image: true, target: 'trail.png', width: 300 });
  });

  it('treats a numeric pipe on an embed as a width, and a non-numeric one as a display', () => {
    expect(scanWikiLinks('![[shot.png|320x200]]')[0].width).toBe(320);
    const [doc] = scanWikiLinks('![[Slow software]]');
    expect(doc).toMatchObject({ embed: true, image: false, target: 'Slow software' });
  });

  it('marks an .m4a embed as audio, not an image, and a plain link is neither (S3c)', () => {
    const [voice] = scanWikiLinks('![[Recording 1.m4a]]');
    expect(voice).toMatchObject({ embed: true, image: false, audio: true });
    const [img] = scanWikiLinks('![[trail.png]]');
    expect(img).toMatchObject({ image: true, audio: false });
    const [link] = scanWikiLinks('[[voice.m4a]]');
    expect(link).toMatchObject({ embed: false, image: false, audio: false });
  });

  it('skips an empty target and tolerates a heading-only link', () => {
    expect(parseWikiInner('', false)).toBeUndefined();
    expect(parseWikiInner('#Just a heading', false)?.heading).toBe('Just a heading');
  });

  it('ignores brackets split across lines', () => {
    expect(scanWikiLinks('[[a\nb]]')).toHaveLength(0);
  });
});

describe('scanTags', () => {
  it('finds nested tags and lowercases them', () => {
    expect(scanTags('about #Work/Deep and #tools, not a#b')).toEqual(['work/deep', 'tools']);
  });
  it('drops trailing punctuation', () => {
    expect(scanTags('a #home/ note')).toEqual(['home']);
  });
});

describe('remote images', () => {
  it('recognises http(s) sources and names the host', () => {
    expect(isRemoteImage('https://example.com/a.png')).toBe(true);
    expect(remoteImageHost('https://example.com/a.png')).toBe('example.com');
    expect(isRemoteImage('/api/blobs/abc')).toBe(false);
    expect(remoteImageHost('not a url')).toBeUndefined();
  });

  it('resolves the src like the browser does: every off-origin spelling is remote', () => {
    expect(isRemoteImage('//tracker.example/pixel.png')).toBe(true);
    expect(remoteImageHost('//tracker.example/pixel.png')).toBe('tracker.example');
    expect(remoteImageHost('  //tracker.example/p.png  ')).toBe('tracker.example');
    // The browser resolves each of these to https://tracker.example/p.png on an https page.
    expect(remoteImageHost('///tracker.example/p.png')).toBe('tracker.example');
    expect(remoteImageHost('\\\\tracker.example\\p.png')).toBe('tracker.example');
    // Single-slash scheme forms resolve off-origin on one page scheme; either one counts.
    expect(remoteImageHost('https:/tracker.example/p.png')).toBe('tracker.example');
    expect(remoteImageHost('https:tracker.example/p.png')).toBe('tracker.example');
    expect(remoteImageHost('http:/tracker.example/p.png')).toBe('tracker.example');
    // Same-origin paths and the CSP's allowed URL kinds stay local under both schemes.
    expect(remoteImageHost('/api/blobs/abc')).toBeUndefined();
    expect(remoteImageHost('files/trail.png')).toBeUndefined();
    expect(remoteImageHost('data:image/png;base64,AAAA')).toBeUndefined();
    expect(remoteImageHost('blob:https://ink.invalid/x')).toBeUndefined();
    // Any other scheme is gated rather than loaded.
    expect(remoteImageHost('javascript:alert(1)')).toBe('javascript');
  });
});
