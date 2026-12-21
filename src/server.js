import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Project } from './project.js';
import { Watcher } from './watcher.js';
import { Jobs } from './jobs.js';
import { Extensions } from './extensions.js';
import { GraphBuilder } from './graph.js';
import { AgentRunner } from './agents.js';
import { changedRanges } from './diff.js';
import { WORKTREE } from './git.js';
import { readJson, writeJson, HOME_DIR } from './util.js';

const PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json' };
const CONFIG = path.join(HOME_DIR, 'config.json');

export class App {
  constructor() { this.jobs = new Jobs(2); this.projects = new Map(); this.watchers = new Map(); this.clients = new Set(); }

  async open(dir) {
    for (const p of this.projects.values()) if (p.root === dir) return p;
    const p = await Project.open(dir, this.jobs);
    if (this.projects.has(p.id)) return this.projects.get(p.id);
    this.projects.set(p.id, p);
    const w = new Watcher(p); w.start(); this.watchers.set(p.id, w);
    const cfg = readJson(CONFIG, {});
    cfg.recentProjects = [p.root, ...(cfg.recentProjects || []).filter((r) => r !== p.root)].slice(0, 15);
    writeJson(CONFIG, cfg);
    return p;
  }

  async reloadExtensions(p) {
    p.extensions = await Extensions.load(p.root, p.settings());
    p.graph = new GraphBuilder(p.root, p.git, p.extensions);
    p.agents = new AgentRunner(p.root, p.extensions);
  }

  /** Reopen recently used repositories so global "analyze selection" can search them. */
  async reopenRecent(max = 6) {
    for (const r of (readJson(CONFIG, {}).recentProjects || []).slice(0, max)) {
      if (!fs.existsSync(r)) continue;
      try { await this.open(r); } catch { /* moved or no longer a repo */ }
    }
  }

  /** Text selected anywhere (another app, a screenshot via OCR, this UI) → find it in a repo → explain. */
  async analyzeSnippet({ text, question, source, project }) {
    text = String(text || '').replace(/\r/g, '');
    if (!text.trim()) throw Object.assign(new Error('No code selected.'), { status: 400 });
    if (text.length > 60000) text = text.slice(0, 60000);
    const projects = [...this.projects.values()];
    if (!projects.length) throw Object.assign(new Error('Open a repository in Code Reviewer first.'), { status: 400 });
    let best = null;
    for (const p of projects) {
      const hit = await p.locate(text).catch(() => null);
      if (hit && (!best || hit.score > best.hit.score)) best = { p, hit };
    }
    if (best) {
      const job = best.p.explain({ file: best.hit.file, start: best.hit.start, end: best.hit.end, question, source });
      const out = { found: true, project: best.p.id, jobId: job.id, file: best.hit.file, start: best.hit.start, end: best.hit.end, matched: best.hit.matched, of: best.hit.of };
      this.broadcast({ type: 'snippet', ...out });
      return out;
    }
    const p = this.projects.get(project) || projects[0];
    const job = p.explainSnippet({ text, question, source });
    const out = { found: false, project: p.id, jobId: job.id };
    this.broadcast({ type: 'snippet', ...out });
    return out;
  }

  broadcast(ev) { const data = `data: ${JSON.stringify(ev)}\n\n`; for (const res of this.clients) res.write(data); }

  listen(port, host = '127.0.0.1') {
    this.jobs.on('event', (e) => this.broadcast(e));
    const server = http.createServer((req, res) => this.handle(req, res).catch((e) => {
      if (!res.headersSent) send(res, e.status || 500, { error: e.message });
      if (!e.status) console.error(e);
    }));
    return new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, host, () => resolve(server)); });
  }

  async handle(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const host = (req.headers.host || '').split(':')[0];
    if (!['localhost', '127.0.0.1', '[::1]'].includes(host)) return send(res, 403, { error: 'forbidden host' });

    if (!url.pathname.startsWith('/api/')) return this.static(url.pathname, res);
    if (url.pathname === '/api/events') return this.sse(req, res);
    if (url.pathname === '/api/health') return send(res, 200, { ok: true, app: 'code-reviewer', projects: this.projects.size, clients: this.clients.size });
    // Custom header = no simple cross-site requests (CSRF protection for a local server).
    if (req.headers['x-code-reviewer'] !== '1') return send(res, 403, { error: 'missing X-Code-Reviewer header' });

    const body = ['POST', 'PATCH', 'PUT'].includes(req.method) ? await readBody(req) : {};
    const q = Object.fromEntries(url.searchParams);
    const seg = url.pathname.split('/').filter(Boolean).slice(1); // after "api"
    const M = req.method;

    if (seg[0] === 'projects' && M === 'GET') {
      return send(res, 200, { open: [...this.projects.values()].map((p) => ({ id: p.id, name: p.name, root: p.root })), recent: readJson(CONFIG, {}).recentProjects || [], cwd: process.cwd() });
    }
    if (seg[0] === 'projects' && seg[1] === 'open' && M === 'POST') {
      const p = await this.open(path.resolve(String(body.path || '').replace(/^~(?=$|[\\/])/, process.env.HOME || process.env.USERPROFILE || '~')));
      return send(res, 200, await p.info());
    }
    if (seg[0] === 'jobs') return send(res, 200, this.jobs.all());
    if (seg[0] === 'snippet' && M === 'POST') return send(res, 202, await this.analyzeSnippet(body));

    if (seg[0] !== 'p') return send(res, 404, { error: 'not found' });
    const p = this.projects.get(seg[1]);
    if (!p) return send(res, 404, { error: 'project not open' });
    const [r, id, action] = seg.slice(2);
    const target = q.target || body.target || WORKTREE;
    const who = await p.git.userName();

    switch (`${M} ${r}${id ? '/:id' : ''}${action ? `/${action}` : ''}`) {
      case 'GET info': return send(res, 200, await p.info());
      case 'GET commits': return send(res, 200, await p.git.log({ limit: +q.limit || 60, skip: +q.skip || 0, file: q.file }));
      case 'GET branches': return send(res, 200, await p.git.branches());
      case 'GET changes': return send(res, 200, await p.changes(target));
      case 'POST why': return send(res, 202, p.generateWhy(target));
      case 'POST notes': return send(res, 200, p.setNote({ ...body, author: who }));
      case 'POST static': return send(res, 202, p.runStatic(target));
      case 'POST review': return send(res, 202, p.runReview(body.kind || 'review', target, { files: body.files }));
      case 'GET reviews': return send(res, 200, p.store.all('reviews').filter((x) => !q.target || x.target === q.target));
      case 'GET reviews/:id': return send(res, 200, p.store.get('reviews', id));
      case 'DELETE reviews/:id': p.store.remove('reviews', id); p.emit('reviews'); return send(res, 200, {});
      case 'GET graph': {
        const settings = p.settings();
        const files = q.target === 'none' ? [] : await p.git.diff(target);
        const graph = await p.graph.build({ changes: changedRanges(files), settings });
        p.graph.lastGraph = graph;
        return send(res, 200, graph);
      }
      case 'GET files': return send(res, 200, await p.git.listFiles());
      case 'GET file': {
        const text = await p.git.readFile(q.path, q.rev);
        const comments = p.store.all('comments').filter((c) => c.file === q.path);
        return send(res, 200, { path: q.path, rev: q.rev || null, text, comments });
      }
      case 'GET search': return send(res, 200, q.q ? await p.git.grep(q.q, { regex: q.regex === '1', ignoreCase: q.case !== '1' }) : []);
      case 'POST explain': return send(res, 202, p.explain(body));
      case 'GET explanations': return send(res, 200, p.store.all('explanations').map(({ code, history, context, ...e }) => e));
      case 'GET explanations/:id': return send(res, 200, p.store.get('explanations', id));
      case 'DELETE explanations/:id': p.store.remove('explanations', id); p.emit('explanations'); return send(res, 200, {});
      case 'GET comments': return send(res, 200, p.store.all('comments').filter((c) => (!q.target || c.target === q.target) && (!q.file || c.file === q.file)));
      case 'POST comments': return send(res, 200, p.addComment({ ...body, author: who }));
      case 'PATCH comments/:id': return send(res, 200, p.updateComment(id, body));
      case 'DELETE comments/:id': p.deleteComment(id); return send(res, 200, {});
      case 'POST comments/:id/reply': return send(res, 200, p.replyComment(id, { body: body.body, author: who }));
      case 'POST comments/:id/propose': return send(res, 202, p.proposeForComment(id));
      case 'POST comments/:id/apply': return send(res, 200, p.applyProposal(id));
      case 'POST comments/:id/discard': return send(res, 200, p.discardProposal(id));
      case 'POST settings': {
        p.store.saveSettings(body.patch || {}, body.scope);
        await this.reloadExtensions(p);
        p.emit('settings');
        return send(res, 200, await p.info());
      }
      case 'POST reload-extensions': await this.reloadExtensions(p); return send(res, 200, await p.info());
      case 'GET export': {
        const out = await p.exportTarget(q.exporter, target);
        res.writeHead(200, { 'Content-Type': out.mime, 'Content-Disposition': `attachment; filename="${out.name}"` });
        return res.end(out.body);
      }
      default: return send(res, 404, { error: `no route ${M} ${url.pathname}` });
    }
  }

  sse(req, res) {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.write(`data: ${JSON.stringify({ type: 'hello', jobs: this.jobs.all() })}\n\n`);
    this.clients.add(res);
    const ping = setInterval(() => res.write(': ping\n\n'), 25000);
    req.on('close', () => { clearInterval(ping); this.clients.delete(res); });
  }

  static(pathname, res) {
    const rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, '');
    const file = path.resolve(PUBLIC, rel);
    if (!file.startsWith(PUBLIC) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return send(res, 404, { error: 'not found' });
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    fs.createReadStream(file).pipe(res);
  }
}

function send(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data ?? null));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let s = ''; req.on('data', (d) => { s += d; if (s.length > 20e6) req.destroy(); });
    req.on('end', () => { try { resolve(s ? JSON.parse(s) : {}); } catch (e) { reject(Object.assign(e, { status: 400 })); } });
    req.on('error', reject);
  });
}
