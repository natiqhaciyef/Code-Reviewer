import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Git, WORKTREE } from './git.js';
import { Store } from './store.js';
import { Extensions } from './extensions.js';
import { GraphBuilder } from './graph.js';
import { AgentRunner, listSkills } from './agents.js';
import { parseDiff, changedRanges } from './diff.js';
import { hash, run, extractJson, uid } from './util.js';
import * as P from './prompts.js';

/** Everything the app knows about one repository. */
export class Project {
  static async open(dir, jobs) {
    const root = await Git.findRoot(path.resolve(dir));
    if (!root) throw Object.assign(new Error(`Not a git repository: ${dir}`), { status: 400 });
    const p = new Project(root, jobs);
    p.extensions = await Extensions.load(root, p.store.settings());
    p.graph = new GraphBuilder(root, p.git, p.extensions);
    p.agents = new AgentRunner(root, p.extensions);
    return p;
  }

  constructor(root, jobs) {
    this.root = root; this.id = hash(root); this.name = path.basename(root);
    this.git = new Git(root); this.store = new Store(root, this.id); this.jobs = jobs;
  }

  settings() { return this.store.settings(); }
  emit(what, extra = {}) { this.jobs.emit('event', { type: 'data', project: this.id, what, ...extra }); }

  async info() {
    const settings = this.settings();
    return {
      id: this.id, name: this.name, root: this.root, branch: await this.git.branch(), head: await this.git.head(),
      user: await this.git.userName(), settings, storeDir: this.store.dir,
      skills: listSkills(this.root, settings), agent: await this.agents.status(settings), ...this.extensions.summary(),
    };
  }

  // ───────────────────────────── changes ─────────────────────────────

  async commitsFor(target) {
    if (target === WORKTREE) return [];
    if (target.includes('..')) { const [b, h] = target.split(/\.\.\.?/); return this.git.log({ limit: 200, ref: `${b}..${h || 'HEAD'}` }); }
    const c = await this.git.commit(target); return c ? [c] : [];
  }

  async changes(target = WORKTREE) {
    const [files, commits] = await Promise.all([this.git.diff(target), this.commitsFor(target)]);
    const notes = this.store.all('notes').filter((n) => n.target === target);
    const comments = this.store.all('comments').filter((c) => c.target === target);
    const reviews = this.store.all('reviews').filter((r) => r.target === target);
    return { target, commits, files, notes, comments, reviews: reviews.map(slimReview) };
  }

  // ───────────────────────────── why notes ─────────────────────────────

  setNote({ target, file = null, hunkId = null, why, author }) {
    const existing = this.store.all('notes').find((n) => n.target === target && n.file === file && n.hunkId === hunkId);
    const rec = existing
      ? this.store.update('notes', existing.id, { why, source: 'user', author })
      : this.store.insert('notes', { target, file, hunkId, why, source: 'user', author });
    this.emit('notes', { target }); return rec;
  }

  /** Commit-message notes always; AI-written "why" per file and hunk when a provider is available. */
  generateWhy(target, { trigger = 'manual' } = {}) {
    return this.jobs.add('why', `Explain why: ${label(target)}`, async (progress) => {
      const files = await this.git.diff(target);
      const commits = await this.commitsFor(target);
      const settings = this.settings();
      const fresh = [];
      const put = (file, hunkId, why, source) => { if (why) fresh.push({ id: uid('n'), createdAt: new Date().toISOString(), target, file, hunkId, why, source }); };

      if (commits.length) {
        const msg = commits.map((c) => `${c.subject}${c.body ? `\n${c.body}` : ''}`).join('\n\n');
        const tickets = [...new Set(msg.match(/\b[A-Z][A-Z0-9]+-\d+\b/g) || [])];
        put(null, null, `From commit message${commits.length > 1 ? 's' : ''}:\n${msg}${tickets.length ? `\n\nTickets: ${tickets.join(', ')}` : ''}`, 'commit-message');
      }
      progress('Asking the change-explainer agent…');
      const { text: diffText } = P.diffForPrompt(files, settings.maxDiffChars);
      const res = await this.agents.ask({ slot: 'why', settings, onProgress: progress, task: P.whyTask({ targetText: P.describeTarget(target, commits), diffText }) });
      if (res) {
        const j = extractJson(res.text);
        if (j) {
          if (j.summary) put(null, 'summary', j.summary, 'ai');
          for (const f of j.files || []) {
            put(f.path, null, f.why, 'ai');
            for (const h of f.hunks || []) put(f.path, h.id, h.why, 'ai');
          }
        } else put(null, 'summary', res.text, 'ai');
      } else progress('No AI provider configured — wrote commit-message notes only.');
      // Merge at the end (the agent may run for minutes): your own notes always win; old AI notes stay if no AI ran.
      const keep = (n) => n.target !== target || n.source === 'user' || (!res && n.source === 'ai');
      const current = this.store.all('notes').filter(keep);
      const taken = new Set(current.filter((n) => n.target === target).map((n) => `${n.file}|${n.hunkId}`));
      this.store.setAll('notes', [...fresh.filter((n) => !taken.has(`${n.file}|${n.hunkId}`)), ...current]);
      this.store.save('notes'); this.emit('notes', { target });
      return { notes: this.store.all('notes').filter((n) => n.target === target).length, ai: !!res, trigger };
    }, { project: this.id, target });
  }

  // ───────────────────────────── checks & reviews ─────────────────────────────

  runStatic(target, { trigger = 'manual' } = {}) {
    return this.jobs.add('static', `Static checks: ${label(target)}`, async () => {
      const files = await this.git.diff(target);
      const findings = [];
      for (const c of this.extensions.checkers) {
        try {
          const out = await c.run({ files, root: this.root, target, settings: this.settings(), readFile: (f) => this.git.readFile(f, target.includes('..') ? undefined : target) });
          for (const f of out || []) findings.push({ checker: c.id, ...f });
        } catch (e) { findings.push({ checker: c.id, severity: 'Minor', title: `Checker failed: ${e.message}` }); }
      }
      const rec = this.saveReview({ kind: 'static', target, trigger, provider: 'built-in', status: 'done', findings, output: summarizeFindings(findings) });
      return { reviewId: rec.id, findings: findings.length };
    }, { project: this.id, target });
  }

  runReview(kind, target, { trigger = 'manual', files: onlyFiles } = {}) {
    const extKind = this.extensions.reviewKinds.find((k) => k.id === kind);
    const slot = extKind ? extKind.skill || 'reviewer' : kind === 'qa' ? 'qa' : 'reviewer';
    return this.jobs.add(kind, `${kind === 'qa' ? 'QA analysis' : extKind?.label || 'AI review'}: ${label(target)}`, async (progress) => {
      const settings = this.settings();
      let files = await this.git.diff(target);
      if (onlyFiles?.length) files = files.filter((f) => onlyFiles.includes(f.path));
      if (!files.length) throw new Error('Nothing to review: no changes in this target.');
      const commits = await this.commitsFor(target);
      const notes = this.store.all('notes').filter((n) => n.target === target).map((n) => `- ${n.file || 'overall'}: ${n.why}`).join('\n');
      const { text: diffText, omitted } = P.diffForPrompt(files, settings.maxDiffChars);
      const res = await this.agents.ask({ slot, settings, onProgress: progress, task: P.reviewTask({ kind, targetText: P.describeTarget(target, commits), diffText, notes, extraInstructions: extKind?.instructions }) });
      if (!res) throw new Error('No AI provider available. Configure Claude Code CLI or the Claude API in Settings (static checks still work without one).');
      const j = extractJson(res.text) || {};
      const output = res.text.replace(/```json[\s\S]*?```\s*$/, '').trim();
      const rec = this.saveReview({ kind, target, trigger, provider: res.provider, skill: res.skill, status: 'done', output, findings: j.findings || [], testPlan: j.testPlan, verdict: j.verdict, omitted });
      return { reviewId: rec.id, findings: rec.findings.length, verdict: rec.verdict };
    }, { project: this.id, target });
  }

  saveReview(r) {
    const rec = this.store.insert('reviews', r);
    const list = this.store.all('reviews'); if (list.length > 300) { list.length = 300; this.store.save('reviews'); }
    this.emit('reviews', { target: r.target }); return rec;
  }

  // ───────────────────────────── explain ("why does this code exist?") ─────────────────────────────

  explain({ file, start, end, rev, question, source }) {
    start = Math.max(1, +start); end = Math.max(start, +end || start);
    return this.jobs.add('explain', `Explain ${file}:${start}-${end}`, async (progress) => {
      const settings = this.settings();
      const src = await this.git.readFile(file, rev);
      const lines = src.split('\n');
      const code = lines.slice(start - 1, end).join('\n');
      progress('Reading git history of the selected lines…');
      const blame = await this.git.blame(file, start, Math.min(end, lines.length), rev);
      const history = [];
      for (const c of blame.commits.filter((x) => !/^0+$/.test(x.sha)).slice(0, 6)) {
        const full = await this.git.commit(c.sha);
        let patch = '';
        try { const f = (await this.git.diff(c.sha)).find((d) => d.path === file || d.newPath === file); if (f) patch = P.diffForPrompt([f], 6000).text; } catch { /* ignore */ }
        history.push({ sha: c.sha, author: c.author, date: c.date, subject: full?.subject || c.summary, body: full?.body || '', lines: c.lines, patch });
      }
      const uncommitted = blame.commits.find((x) => /^0+$/.test(x.sha));
      progress('Looking up callers in the logic graph…');
      let context = null;
      try { this.graph.lastGraph = null; context = await this.graph.context(file, start, end, settings); } catch { /* optional */ }
      const res = await this.agents.ask({ slot: 'explainer', settings, onProgress: progress, task: P.explainTask({ file, start, end, code, question, history, context }) });
      const markdown = res ? res.text : heuristicExplanation({ file, start, end, history, context, uncommitted });
      const rec = this.store.insert('explanations', { file, start, end, rev: rev || null, question: question || '', code, history: history.map(({ patch, ...h }) => h), context, markdown, provider: res?.provider || 'history-only', source: source || null });
      this.emit('explanations'); return { explanationId: rec.id };
    }, { project: this.id });
  }

  /**
   * Find where a pasted / OCR'd snippet lives in this repository.
   * Tolerant of lost indentation and spacing; returns the best file and line range.
   */
  async locate(text) {
    const lines = text.replace(/\r/g, '').replace(/^(\s*\n)+/, '').replace(/\s+$/, '').split('\n');
    const cands = lines.map((l, i) => ({ i, t: l.trim() }))
      .filter((c) => c.t.length >= 6 && /[A-Za-z0-9]/.test(c.t) && !/^[{}()[\];,\s]*$/.test(c.t))
      .sort((a, b) => b.t.length - a.t.length).slice(0, 8);
    if (!cands.length) return null;
    // Spacing is unreliable (OCR, reformatting): allow optional whitespace between words and around punctuation.
    const escCh = (c) => (/[.[\]()*+?{}|^$\\]/.test(c) ? `\\${c}` : c);
    const word = (c) => /\w/.test(c);
    const ere = (t) => t.split(/\s+/).map((tok) => [...tok].map((c, i) => (i && !(word(c) && word(tok[i - 1])) ? '[[:space:]]*' : '') + escCh(c)).join('')).join('[[:space:]]*');
    const byFile = new Map();
    for (const c of cands) {
      const hits = await this.git.grep(ere(c.t), { regex: true, ignoreCase: false, limit: 50 });
      const files = new Set();
      for (const h of hits) {
        if (files.has(`${h.file}:${h.line}`)) continue; files.add(`${h.file}:${h.line}`);
        if (!byFile.has(h.file)) byFile.set(h.file, []);
        byFile.get(h.file).push({ cand: c.i, line: h.line, weight: c.t.length });
      }
    }
    let best = null;
    for (const [file, hits] of byFile) {
      // The most common implied start line wins (hit line − position in the snippet).
      const starts = new Map();
      for (const h of hits) { const st = h.line - h.cand; starts.set(st, (starts.get(st) || 0) + h.weight); }
      const [start, score] = [...starts].sort((a, b) => b[1] - a[1])[0];
      const distinct = new Set(hits.filter((h) => h.line - h.cand === start).map((h) => h.cand)).size;
      const s = score * distinct;
      if (!best || s > best.score) best = { file, start: Math.max(1, start), end: Math.max(1, start) + lines.length - 1, score: s, matched: distinct, of: cands.length };
    }
    return best;
  }

  /** Explain a snippet that could not be found in any open repository. */
  explainSnippet({ text, question, source }) {
    return this.jobs.add('explain', `Explain selection${source ? ` from ${source}` : ''}`, async (progress) => {
      const settings = this.settings();
      const res = await this.agents.ask({ slot: 'explainer', settings, onProgress: progress, task: P.explainTask({ file: `(selection${source ? ` from ${source}` : ''}, not found in ${this.name})`, start: 1, end: text.split('\n').length, code: text, question, history: [], context: null }) });
      const markdown = res ? res.text : `### Selection${source ? ` from ${source}` : ''}\n_This code was not found in the open repositories and no AI provider is configured, so there is no history to explain it from._\n\nOpen the repository it belongs to (top bar → Open…) and press ⌃⌘S again.`;
      const rec = this.store.insert('explanations', { file: null, start: 0, end: 0, question: question || '', code: text, history: [], context: null, markdown, provider: res?.provider || 'none', source: source || null });
      this.emit('explanations'); return { explanationId: rec.id };
    }, { project: this.id });
  }

  // ───────────────────────────── comments ─────────────────────────────

  addComment(c) {
    if (!c.file || !c.body) throw Object.assign(new Error('file and body are required'), { status: 400 });
    const rec = this.store.insert('comments', { target: c.target || WORKTREE, file: c.file, line: +c.line || 1, endLine: +(c.endLine || c.line) || 1, side: c.side || 'new', type: c.type || 'note', body: c.body, author: c.author, status: 'open', replies: [], code: c.code || '' });
    this.emit('comments'); return rec;
  }

  updateComment(id, patch) {
    const allowed = {}; for (const k of ['body', 'type', 'status']) if (patch[k] != null) allowed[k] = patch[k];
    const rec = this.store.update('comments', id, allowed); this.emit('comments'); return rec;
  }

  replyComment(id, { body, author }) {
    const rec = this.store.update('comments', id, (c) => { c.replies.push({ id: uid('r'), body, author, at: new Date().toISOString() }); });
    this.emit('comments'); return rec;
  }

  deleteComment(id) { this.store.remove('comments', id); this.emit('comments'); }

  /** Ask the rewriter agent for a concrete change that addresses an actionable comment. */
  proposeForComment(id) {
    const comment = this.store.get('comments', id);
    if (!comment) throw Object.assign(new Error('comment not found'), { status: 404 });
    const typeDef = this.extensions.commentTypes.find((t) => t.id === comment.type);
    this.store.update('comments', id, { status: 'in-progress' }); this.emit('comments');
    return this.jobs.add('rewrite', `Agent: ${typeDef?.label || comment.type} on ${comment.file}:${comment.line}`, async (progress) => {
      try {
        const settings = this.settings();
        const src = fs.readFileSync(this.git.safePath(comment.file), 'utf8');
        const lines = src.split('\n');
        let from = 1; let to = lines.length; let windowNote = '';
        if (src.length > 80000) { from = Math.max(1, comment.line - 250); to = Math.min(lines.length, comment.endLine + 250); windowNote = ` — showing lines ${from}-${to} of ${lines.length}`; }
        const numbered = lines.slice(from - 1, to).map((l, i) => `${String(from + i).padStart(5)}| ${l}`).join('\n');
        const res = await this.agents.ask({ slot: 'rewriter', settings, onProgress: progress, task: P.rewriteTask({ comment, typeDef, file: comment.file, numbered, windowNote }) });
        if (!res) throw new Error('No AI provider available to propose a change.');
        const j = extractJson(res.text);
        if (!j?.edits?.length) throw new Error(`The agent did not return edits:\n${res.text.slice(0, 1500)}`);
        const proposal = await this.buildProposal(j.edits);
        proposal.summary = j.summary || ''; proposal.explanation = res.text.replace(/```json[\s\S]*?```/, '').trim(); proposal.provider = res.provider;
        this.store.update('comments', id, { status: 'proposed', proposal });
        this.emit('comments'); return { commentId: id, files: proposal.files.length };
      } catch (e) {
        this.store.update('comments', id, { status: 'open', proposalError: e.message }); this.emit('comments'); throw e;
      }
    }, { project: this.id });
  }

  async buildProposal(edits) {
    const byFile = new Map();
    for (const e of edits) { if (!byFile.has(e.file)) byFile.set(e.file, []); byFile.get(e.file).push(e); }
    const files = [];
    for (const [file, list] of byFile) {
      const abs = this.git.safePath(file);
      const before = fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : '';
      const after = applyEdits(before, list);
      files.push({ file, baseHash: hash(before), edits: list, diff: await this.previewDiff(file, before, after) });
    }
    return { files, createdAt: new Date().toISOString() };
  }

  async previewDiff(file, before, after) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cr-'));
    const a = path.join(dir, 'a'); const b = path.join(dir, 'b');
    fs.writeFileSync(a, before); fs.writeFileSync(b, after);
    const { stdout } = await run('git', ['diff', '--no-index', '-U3', a, b], { allowFail: true });
    fs.rmSync(dir, { recursive: true, force: true });
    const [f] = parseDiff(stdout); if (f) { f.path = file; f.newPath = file; f.oldPath = file; }
    return f || null;
  }

  applyProposal(id) {
    const comment = this.store.get('comments', id);
    if (!comment?.proposal) throw Object.assign(new Error('no proposal to apply'), { status: 400 });
    for (const f of comment.proposal.files) {
      const abs = this.git.safePath(f.file);
      const cur = fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : '';
      if (hash(cur) !== f.baseHash) throw Object.assign(new Error(`${f.file} changed since the proposal was made — ask the agent again.`), { status: 409 });
    }
    for (const f of comment.proposal.files) {
      const abs = this.git.safePath(f.file);
      const cur = fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : '';
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, applyEdits(cur, f.edits));
    }
    const rec = this.store.update('comments', id, { status: 'applied', appliedAt: new Date().toISOString() });
    this.emit('comments'); this.emit('repo'); return rec;
  }

  discardProposal(id) {
    const rec = this.store.update('comments', id, { status: 'open', proposal: null }); this.emit('comments'); return rec;
  }

  // ───────────────────────────── export ─────────────────────────────

  async exportTarget(exporterId, target) {
    const ex = this.extensions.exporters.find((e) => e.id === exporterId);
    if (!ex) throw Object.assign(new Error(`Unknown exporter ${exporterId}`), { status: 404 });
    const data = await this.changes(target);
    data.reviews = this.store.all('reviews').filter((r) => r.target === target);
    return { name: `review-${label(target).replace(/[^\w.-]+/g, '_')}.${ex.ext}`, mime: ex.mime, body: await ex.export({ ...data, project: this.name }) };
  }
}

function applyEdits(src, edits) {
  const lines = src.split('\n');
  const sorted = [...edits].sort((a, b) => b.startLine - a.startLine);
  for (const e of sorted) {
    const start = Math.max(1, +e.startLine);
    const end = Math.max(start - 1, +e.endLine);
    const repl = e.replacement === '' || e.replacement == null ? [] : String(e.replacement).replace(/\n$/, '').split('\n');
    lines.splice(start - 1, end - start + 1, ...repl);
  }
  return lines.join('\n');
}

function heuristicExplanation({ file, start, end, history, context, uncommitted }) {
  const out = [`### ${file} lines ${start}-${end}`, '_No AI provider configured — this explanation is built from git history and the logic graph only._', ''];
  if (context?.symbol) out.push(`**Inside:** ${context.symbol.kind} \`${context.symbol.name}\` (lines ${context.symbol.line}-${context.symbol.end})`);
  if (context?.callers?.length) out.push(`**Used by:** ${context.callers.map((c) => `\`${c.replace(/@\d+$/, '')}\``).join(', ')}`);
  if (context?.importers?.length) out.push(`**File imported by:** ${context.importers.map((c) => `\`${c}\``).join(', ')}`);
  out.push('', '#### Why it was written (from the commits that introduced these lines)');
  if (!history.length) out.push('No committed history for these lines.');
  for (const h of history) out.push(`- **${h.subject}** — ${h.author}, ${h.date?.slice(0, 10)} (\`${h.sha.slice(0, 8)}\`, lines ${h.lines.join(', ')})${h.body ? `\n  > ${h.body.replace(/\n/g, '\n  > ')}` : ''}`);
  if (uncommitted) out.push(`- Lines ${uncommitted.lines.join(', ')} are uncommitted changes.`);
  return out.join('\n');
}

function summarizeFindings(f) {
  if (!f.length) return 'No issues found by static checks.';
  const by = {}; for (const x of f) by[x.severity || 'Minor'] = (by[x.severity || 'Minor'] || 0) + 1;
  return `Static checks found ${f.length} issue(s): ${Object.entries(by).map(([k, v]) => `${v} ${k}`).join(', ')}.`;
}

function slimReview(r) { return { id: r.id, kind: r.kind, status: r.status, createdAt: r.createdAt, trigger: r.trigger, verdict: r.verdict, findings: r.findings }; }

export function label(target) { return target === WORKTREE ? 'working changes' : target.includes('..') ? target : target.slice(0, 8); }
