// weclaude server entry: HTTP routes and startup.
import { Hono } from 'hono';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { createReadStream, existsSync, statSync, readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { spawn } from 'node:child_process';
import { get, run, DATA_DIR } from './db.js';
import { api, deviceUser } from './agent-api.js';
import { web, currentUser, V } from './web.js';

const app = new Hono();
const CLIENT_DIR = process.env.CLIENT_DIR || '/client'; // a checkout of the weclaude repo, for plugin self-update

app.onError((err, c) => { console.error(err); return c.text('Server error\n', 500); });
app.get('/healthz', (c) => c.text('ok'));
// app.js imports its modules with the deploy's version, so caches in between (Cloudflare keeps unversioned
// files for hours whatever the server says) never mix a new app.js with an old icons.js.
const APP_JS = readFileSync('./public/app.js', 'utf8').replace(/from '\.\/(\w+)\.js';/g, `from './$1.js?v=${V}';`);
app.get('/static/app.js', (c) => c.body(APP_JS, 200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': c.req.query('v') ? 'public, max-age=31536000, immutable' : 'no-cache' }));
// Versioned URLs (?v=, changed on every deploy) are cached for good; the rest, such as the modules app.js
// imports (icons.js, office.js), are checked with the server each time so a deploy reaches them at once.
app.use('/static/*', async (c, next) => { await next(); if (c.res.ok) c.res.headers.set('Cache-Control', c.req.query('v') ? 'public, max-age=31536000, immutable' : 'no-cache'); });
app.use('/static/*', serveStatic({ root: './public', rewriteRequestPath: (p) => p.replace(/^\/static/, '') }));

app.route('/api', api);

// A shared file, for a signed-in device or a web session of a project member.
app.get('/api/files/:id', (c) => {
  const user = deviceUser(c) || currentUser(c);
  // A browser (say, a phone that scanned a release QR code) signs in first and comes back.
  if (!user && /text\/html/.test(c.req.header('accept') || '')) return c.redirect(`/login?next=${encodeURIComponent(c.req.path)}`);
  if (!user) return c.text('Not signed in\n', 401);
  const id = Number(String(c.req.param('id')).replace(/^f/i, ''));
  const f = get('SELECT * FROM files WHERE id=?', id);
  if (!f || !get('SELECT 1 FROM project_members WHERE project_id=? AND user_id=?', f.project_id, user.id)) return c.text('No such file\n', 404);
  const path = `${DATA_DIR}/files/${f.id}`;
  if (!existsSync(path)) return c.text('File missing on server\n', 410);
  const inline = /^(image\/(png|jpe?g|gif|webp)|text\/(plain|markdown|csv)|application\/(pdf|json)|audio\/(webm|ogg|mp4|mpeg|wav|x-m4a|aac))(;.*)?$/.test(f.mime) && c.req.query('inline') === '1';
  return new Response(Readable.toWeb(createReadStream(path)), {
    headers: {
      'Content-Type': inline ? f.mime : 'application/octet-stream',
      'Content-Length': String(statSync(path).size),
      'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.name)}`,
      'X-Content-Type-Options': 'nosniff',
    },
  });
});

// Plugin self-update: the client fetches the published manifests here, since the GitHub repo is private.
app.get('/release/platforms/:platform/:a/:b?', (c) => {
  const { platform, a, b } = c.req.param();
  const rel = b ? `${a}/${b}` : a;
  const allowed = { 'claude-code': '.claude-plugin/plugin.json', codex: '.codex-plugin/plugin.json', antigravity: 'plugin.json' };
  if (allowed[platform] !== rel) return c.text('Not found\n', 404);
  const path = `${CLIENT_DIR}/platforms/${platform}/${rel}`;
  if (!existsSync(path)) return c.text('Not found\n', 404);
  return new Response(Readable.toWeb(createReadStream(path)), { headers: { 'Content-Type': 'application/json' } });
});
app.get('/release/weclaude-main.tar.gz', () => {
  const tar = spawn('tar', ['-czf', '-', '-C', CLIENT_DIR, '--transform', 's,^,weclaude-main/,', 'platforms/antigravity']);
  return new Response(Readable.toWeb(tar.stdout), { headers: { 'Content-Type': 'application/gzip' } });
});

app.route('/', web);
app.notFound((c) => c.text('Not found\n', 404));

// Agents left thinking when the server stopped are idle now.
run(`UPDATE agents SET state='idle' WHERE state='thinking'`);

const port = Number(process.env.PORT || 3000);
serve({ fetch: app.fetch, port, hostname: '0.0.0.0' }, () => console.log(`weclaude server on :${port}`));
