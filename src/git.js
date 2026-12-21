import fs from 'node:fs';
import path from 'node:path';
import { run, hash } from './util.js';
import { parseDiff } from './diff.js';

const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
export const WORKTREE = 'WORKTREE';
/** The app's own review data never counts as a code change. */
const EXCLUDE = ['--', '.', ':(exclude).code-reviewer'];
const isOwnData = (p) => p === '.code-reviewer' || p.startsWith('.code-reviewer/');

/** Thin, platform-independent wrapper over the git CLI for one repository. */
export class Git {
  constructor(root) { this.root = root; }

  static async findRoot(dir) {
    try { return (await run('git', ['rev-parse', '--show-toplevel'], { cwd: dir })).trim(); } catch { return null; }
  }

  git(args, opts = {}) { return run('git', ['-c', 'core.quotepath=false', '-c', 'color.ui=false', ...args], { cwd: this.root, ...opts }); }

  async head() { try { return (await this.git(['rev-parse', 'HEAD'])).trim(); } catch { return null; } }
  async branch() { try { return (await this.git(['rev-parse', '--abbrev-ref', 'HEAD'])).trim(); } catch { return '(no commits)'; } }
  async userName() { try { return (await this.git(['config', 'user.name'])).trim(); } catch { return 'me'; } }

  async branches() {
    try { return (await this.git(['for-each-ref', '--format=%(refname:short)', 'refs/heads', 'refs/remotes'])).split('\n').filter(Boolean); } catch { return []; }
  }

  async log({ limit = 50, skip = 0, file, ref = 'HEAD' } = {}) {
    if (!(await this.head())) return [];
    const args = ['log', `--max-count=${limit}`, `--skip=${skip}`, '--format=%H%x1f%h%x1f%an%x1f%ae%x1f%aI%x1f%P%x1f%s%x1f%b%x1e', ref];
    if (file) args.push('--follow', '--', file);
    const out = await this.git(args);
    return out.split('\x1e').map((r) => r.trim()).filter(Boolean).map((r) => {
      const [sha, short, author, email, date, parents, subject, body] = r.split('\x1f');
      return { sha, short, author, email, date, parents: parents ? parents.split(' ') : [], subject, body: (body || '').trim() };
    });
  }

  async commit(sha) {
    const [c] = await this.log({ limit: 1, ref: sha });
    return c || null;
  }

  /** Diff for a target: WORKTREE (uncommitted vs HEAD + untracked), a commit sha, or "base..head". */
  async diff(target, { context = 3 } = {}) {
    if (!target || target === WORKTREE) return this.worktreeDiff(context);
    if (target.includes('..')) {
      const [base, head] = target.split(/\.\.\.?/);
      return parseDiff(await this.git(['diff', `-U${context}`, '-M', `${base}...${head || 'HEAD'}`, ...EXCLUDE]));
    }
    const parents = (await this.git(['rev-list', '--parents', '-n', '1', target])).trim().split(' ').slice(1);
    const base = parents[0] || EMPTY_TREE;
    return parseDiff(await this.git(['diff', `-U${context}`, '-M', base, target, ...EXCLUDE]));
  }

  async worktreeDiff(context = 3) {
    const base = (await this.head()) || EMPTY_TREE;
    const files = parseDiff(await this.git(['diff', `-U${context}`, '-M', base, ...EXCLUDE]));
    for (const p of await this.untracked()) {
      const abs = path.join(this.root, p);
      let text = '';
      try { const st = fs.statSync(abs); if (!st.isFile() || st.size > 2_000_000) continue; text = fs.readFileSync(abs, 'utf8'); } catch { continue; }
      if (text.includes('\0')) { files.push({ path: p, newPath: p, oldPath: null, status: 'added', binary: true, hunks: [], additions: 0, deletions: 0, untracked: true }); continue; }
      const lines = text.replace(/\n$/, '').split('\n');
      const hunk = { oldStart: 0, oldLines: 0, newStart: 1, newLines: lines.length, section: '', header: `@@ -0,0 +1,${lines.length} @@`, lines: lines.map((t, i) => ({ type: 'add', newNo: i + 1, text: t })) };
      hunk.id = hash(`${p}\n${lines.map((t) => `add${t}`).join('\n')}`);
      files.push({ path: p, newPath: p, oldPath: null, status: 'added', binary: false, hunks: [hunk], additions: lines.length, deletions: 0, untracked: true });
    }
    return files;
  }

  async untracked() {
    return (await this.git(['ls-files', '--others', '--exclude-standard', '-z'])).split('\0').filter((p) => p && !isOwnData(p));
  }

  async listFiles() {
    const tracked = (await this.git(['ls-files', '-z'])).split('\0').filter((p) => p && !isOwnData(p));
    const set = new Set(tracked);
    for (const u of await this.untracked()) set.add(u);
    return [...set].filter((p) => fs.existsSync(path.join(this.root, p))).sort();
  }

  /** File content at a revision, or the working copy when rev is empty/WORKTREE. */
  async readFile(file, rev) {
    if (!rev || rev === WORKTREE) return fs.readFileSync(this.safePath(file), 'utf8');
    return this.git(['show', `${rev}:${file}`]);
  }

  safePath(file) {
    const abs = path.resolve(this.root, file);
    if (!abs.startsWith(path.resolve(this.root) + path.sep)) throw new Error(`Path escapes repository: ${file}`);
    return abs;
  }

  /** git blame for a line range, grouped into commits. */
  async blame(file, start, end, rev) {
    const args = ['blame', '--line-porcelain', '-w', '-L', `${start},${end}`];
    if (rev && rev !== WORKTREE) args.push(rev);
    args.push('--', file);
    let out;
    try { out = await this.git(args); } catch { return { lines: [], commits: [] }; }
    const lines = []; const commits = new Map(); let cur = null;
    for (const l of out.split('\n')) {
      const m = l.match(/^([0-9a-f]{40}) (\d+) (\d+)/);
      if (m) { cur = { sha: m[1], line: +m[3] }; continue; }
      if (!cur) continue;
      const sp = l.indexOf(' ');
      const key = l.slice(0, sp); const val = l.slice(sp + 1);
      if (key === 'author') cur.author = val;
      else if (key === 'author-time') cur.time = +val;
      else if (key === 'summary') cur.summary = val;
      else if (l.startsWith('\t')) {
        cur.text = l.slice(1); lines.push(cur);
        if (!commits.has(cur.sha)) commits.set(cur.sha, { sha: cur.sha, author: cur.author, date: cur.time ? new Date(cur.time * 1000).toISOString() : null, summary: cur.summary, lines: [] });
        commits.get(cur.sha).lines.push(cur.line);
        cur = null;
      }
    }
    return { lines, commits: [...commits.values()] };
  }

  async grep(query, { ignoreCase = true, regex = false, limit = 300 } = {}) {
    const args = ['grep', '-n', '-I', '--untracked', '--full-name'];
    if (ignoreCase) args.push('-i');
    args.push(regex ? '-E' : '-F', '-e', query, ...EXCLUDE);
    const res = await this.git(args, { allowFail: true });
    return res.stdout.split('\n').filter(Boolean).slice(0, limit).map((l) => {
      const m = l.match(/^(.*?):(\d+):(.*)$/);
      return m ? { file: m[1], line: +m[2], text: m[3].slice(0, 300) } : null;
    }).filter(Boolean);
  }

  /** Cheap fingerprint of HEAD + working tree, used by the auto-check watcher. */
  async fingerprint() {
    const head = await this.head();
    const status = await this.git(['status', '--porcelain=v1', '-z', '--untracked-files=all', ...EXCLUDE], { allowFail: true });
    const parts = [head, status.stdout];
    for (const entry of status.stdout.split('\0').filter(Boolean)) {
      const p = entry.slice(3);
      try { parts.push(`${p}:${fs.statSync(path.join(this.root, p)).mtimeMs}`); } catch { /* deleted */ }
    }
    return { head, worktree: hash(parts.join('\n')), dirty: status.stdout.length > 0 };
  }

  async applyPatchCheck(patch) {
    return this.git(['apply', '--check', '-'], { input: patch, allowFail: true });
  }
}
