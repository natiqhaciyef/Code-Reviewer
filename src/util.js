import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

export const HOME_DIR = path.join(os.homedir(), '.code-reviewer');

export function hash(text, len = 12) {
  return crypto.createHash('sha1').update(String(text)).digest('hex').slice(0, len);
}

export function uid(prefix = '') {
  return prefix + Date.now().toString(36) + crypto.randomBytes(3).toString('hex');
}

/** Run a command and resolve with stdout. Never goes through a shell. */
export function run(cmd, args, { cwd, input, maxBuffer = 256 * 1024 * 1024, timeout = 0, env, allowFail = false } = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile(cmd, args, { cwd, maxBuffer, timeout, env: env || process.env, windowsHide: true }, (err, stdout, stderr) => {
      if (err && !allowFail) {
        err.stderr = stderr;
        err.message = `${cmd} ${args.slice(0, 3).join(' ')} failed: ${stderr || err.message}`;
        return reject(err);
      }
      resolve(allowFail ? { stdout, stderr, code: err ? err.code : 0 } : stdout);
    });
    if (input != null) { child.stdin.end(input); }
  });
}

/** Spawn a long-running process, streaming output lines to onLine. */
export function runStreaming(cmd, args, { cwd, input, onLine, timeout = 0, env } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd, env: env || process.env, windowsHide: true });
    let out = '';
    let err = '';
    let timer = null;
    if (timeout) timer = setTimeout(() => { child.kill(); reject(new Error(`${cmd} timed out after ${timeout / 1000}s`)); }, timeout);
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; if (onLine) String(d).split('\n').filter(Boolean).forEach(onLine); });
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) return reject(new Error(`${cmd} exited with ${code}: ${err.slice(-2000)}`));
      resolve(out);
    });
    if (input != null) child.stdin.end(input); else child.stdin.end();
  });
}

export function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

export function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
}

export function deepMerge(base, over) {
  if (Array.isArray(over) || typeof over !== 'object' || over === null) return over === undefined ? base : over;
  const out = { ...(base || {}) };
  for (const [k, v] of Object.entries(over)) out[k] = (v && typeof v === 'object' && !Array.isArray(v)) ? deepMerge(out[k], v) : v;
  return out;
}

/** Convert a glob-ish pattern (supports **, *, ?) to a RegExp over forward-slash paths. */
export function globToRegex(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') { re += '.*'; i++; if (glob[i + 1] === '/') i++; } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`(^|/)${re}($|/)`);
}

export function truncate(text, max) {
  if (!text || text.length <= max) return text || '';
  return `${text.slice(0, max)}\n… [truncated ${text.length - max} characters]`;
}

export function toPosix(p) { return p.split(path.sep).join('/'); }

/** Extract the last ```json fenced block (or bare JSON) from model output. */
export function extractJson(text) {
  if (!text) return null;
  const blocks = [...text.matchAll(/```json\s*([\s\S]*?)```/g)];
  const candidates = blocks.length ? blocks.map((m) => m[1]).reverse() : [text];
  for (const c of candidates) {
    try { return JSON.parse(c.trim()); } catch { /* try next */ }
  }
  const first = text.search(/[[{]/);
  if (first >= 0) { try { return JSON.parse(text.slice(first)); } catch { /* ignore */ } }
  return null;
}

export function openInBrowser(url) {
  const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open';
  const args = process.platform === 'win32' ? ['/c', 'start', '', url] : [url];
  try { spawn(cmd, args, { detached: true, stdio: 'ignore' }).unref(); } catch { /* ignore */ }
}
