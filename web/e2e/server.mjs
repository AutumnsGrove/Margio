// Starts the real binary against a throwaway synthetic vault for Playwright (docs/TESTING.md: Playwright
// against the real binary with the fake world). No real note content: every fixture below is invented.
import { spawn, spawnSync } from 'node:child_process';
import { createServer, request as httpRequest } from 'node:http';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '..', '..');
const port = Number(process.env.INK_E2E_PORT ?? 8912);
const host = `127.0.0.1:${port}`;
const origin = `http://${host}`;
const owner = 'e2e@example.test';
// The binary listens one port up, behind a tiny proxy that adds the identity header to every request the way
// `tailscale serve` does. Playwright cannot add its extra headers to the browser's own service worker script
// fetch, and production never has that problem: tailscale serve stamps every request.
const backendPort = port + 1000;
const backendHost = `127.0.0.1:${backendPort}`;

const work = mkdtempSync(join(tmpdir(), 'ink-e2e-'));
const data = join(work, 'data');
const vault = join(data, 'vault');
const updates = join(work, 'update-signal');
mkdirSync(vault, { recursive: true });
mkdirSync(updates, { recursive: true });

function note(path, content) {
  const full = join(vault, path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
}

note(
  'Notes/Slow software.md',
  [
    '---',
    'title: Slow software',
    'tags: [writing, tools]',
    'aliases:',
    '  - calm tools',
    'mood: calm',
    '---',
    '',
    '# Slow software',
    '',
    'Software that waits for you, with **bold** and *italic* and `inline code` and ==a highlight==.',
    '',
    'A link to [[Garden of small tools|the garden]] and [an essay](https://example.test/essay).',
    '',
    '- [ ] one thing to do',
    '- [x] a done thing',
    '',
    '> [!tip] A gentle tip',
    '> Body of the tip.',
    '',
    '| Tool | Pace |',
    '|------|------|',
    '| Editor | Slow |',
    '',
    'Euler wrote $e^{i\\pi} = -1$ once.',
    '',
    '```mermaid',
    'graph TD; A-->B;',
    '```',
    '',
    '```js',
    'const x = 1;',
    '```',
    '',
    '![a remote pixel](https://tracker.example/pixel.png)',
    '',
    'A margin note.[^1] and a second one.[^2]',
    '',
    '[^1]: A quiet footnote.',
    '[^2]: Another quiet footnote.',
    '',
  ].join('\n'),
);

note(
  'Notes/Garden of small tools.md',
  '# Garden of small tools\n\nA running list of small programs.\n\nBack to [[Slow software]].\n',
);

note(
  'Notes/Link playground.md',
  [
    '# Link playground',
    '',
    'A dangling [[Unwritten place]] sits here, and a path link [[Ideas/Path playground|x]].',
    '',
    'A note link [[Garden of small tools|the garden]] and a heading link [[Garden of small tools#Garden of small tools|garden heading]].',
    '',
    'A note transclusion follows.',
    '',
    '![[Garden of small tools]]',
    '',
  ].join('\n'),
);

note(
  'Projects/Weekend workshop.md',
  '# Weekend workshop\n\nSaturday session in the studio, with [[Maya Chen]].\n',
);

note('Archive/2024/Year note.md', '# Year note\n\nOne level down.\n');

note('Archive/2024/Deep/Field log.md', '# Field log\n\nA nested archive note.\n');

note('Archive/Loose note.md', '# Loose note\n\nAt the archive door.\n');

note(
  'People/Maya Chen.md',
  '---\ntags: [person]\n---\n\nRuns the studio. Prefers email in the morning.\n',
);

writeFileSync(join(updates, 'heartbeat'), '2026-12-21T20:34:19Z\n');
writeFileSync(
  join(updates, 'available.json'),
  JSON.stringify({
    current: 'sha256:00000000000000000000000000000000000000000000000000000000000000aa',
    latest: 'sha256:00000000000000000000000000000000000000000000000000000000000000bb',
    latest_digest:
      'ghcr.io/autumnsgrove/ink@sha256:00000000000000000000000000000000000000000000000000000000000000bb',
    checked_at: '2026-12-21T20:30:00Z',
    update_available: true,
  }) + '\n',
);
writeFileSync(
  join(updates, 'result'),
  JSON.stringify({
    status: 'ok',
    detail: 'updated to synthetic',
    target:
      'ghcr.io/autumnsgrove/ink@sha256:00000000000000000000000000000000000000000000000000000000000000aa',
    finished_at: '2026-12-21T20:34:28Z',
  }) + '\n',
);

const bin = join(repo, 'bin', 'ink');
const env = {
  ...process.env,
  INK_ADDR: backendHost,
  INK_DATA_DIR: data,
  INK_UPDATE_DIR: updates,
  INK_OWNER_LOGIN: owner,
  INK_ALLOWED_HOSTS: host,
  INK_ALLOWED_ORIGINS: origin,
};
// Seed the index from the synthetic vault the way an import would: reindex before serving.
const reindex = spawnSync(bin, ['reindex'], { cwd: repo, env, stdio: 'inherit' });
if (reindex.status !== 0) {
  console.error('ink reindex failed');
  process.exit(1);
}
const child = spawn(bin, ['serve'], { cwd: repo, env, stdio: ['ignore', 'inherit', 'inherit'] });

const proxy = createServer((req, res) => {
  const headers = { ...req.headers, 'tailscale-user-login': owner };
  const upstream = httpRequest(
    { host: '127.0.0.1', port: backendPort, method: req.method, path: req.url, headers },
    (up) => {
      res.writeHead(up.statusCode ?? 502, up.headers);
      up.pipe(res);
    },
  );
  upstream.on('error', () => {
    if (!res.headersSent) res.writeHead(502);
    res.end('bad gateway');
  });
  req.pipe(upstream);
});
proxy.listen(port, '127.0.0.1');

function stop() {
  proxy.close();
  child.kill('SIGTERM');
  try {
    rmSync(work, { recursive: true, force: true });
  } catch {
    // best effort
  }
}
process.on('SIGTERM', () => {
  stop();
  process.exit(0);
});
process.on('SIGINT', () => {
  stop();
  process.exit(0);
});
child.on('exit', (code) => {
  try {
    rmSync(work, { recursive: true, force: true });
  } catch {
    // best effort
  }
  process.exit(code ?? 0);
});
