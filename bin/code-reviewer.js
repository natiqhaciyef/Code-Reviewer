#!/usr/bin/env node
import path from 'node:path';
import { App } from '../src/server.js';
import { Project } from '../src/project.js';
import { Jobs } from '../src/jobs.js';
import { WORKTREE } from '../src/git.js';
import { openInBrowser } from '../src/util.js';
import { snip } from '../src/snip.js';

const HELP = `code-reviewer — review any git project: diffs + why-notes, logic graph, AI reviewer/QA skills

Usage
  code-reviewer serve   [repo] [--port 4870] [--no-open]   Start the web app (default command)
  code-reviewer check   [repo] [--target WORKTREE|<sha>|<base>..<head>]
                                                            Run static checks (extensions); exit 1 on Blocker
  code-reviewer review  [repo] [--kind review|qa] [--target …]   Run the AI reviewer / QA skill, print the report
  code-reviewer why     [repo] [--target …]                 Write "why" notes for a change
  code-reviewer explain <file>:<start>[-<end>] [repo] [--question "…"]
                                                            Explain why that code exists
  code-reviewer snip    [--clipboard] [--port 4870]         Analyze the code selected in any app (bind to a
                                                            global hotkey; see desktop/windows, desktop/linux)

The repo defaults to the current directory. Works on macOS, Linux and Windows (needs Node 18+ and git).`;

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--no-')) args[a.slice(5)] = false;
    else if (a.startsWith('--')) { const [k, v] = a.slice(2).split('='); args[k] = v ?? (argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true); }
    else args._.push(a);
  }
  return args;
}

function waitJob(jobs, job) {
  return new Promise((resolve, reject) => {
    const on = (e) => {
      if (e.type !== 'job' || e.job.id !== job.id) return;
      if (e.job.status === 'running' && e.job.log.length) process.stderr.write(`  ${e.job.log[e.job.log.length - 1]}\n`);
      if (e.job.status === 'done') { jobs.off('event', on); resolve(e.job.result); }
      if (e.job.status === 'failed') { jobs.off('event', on); reject(new Error(e.job.error)); }
    };
    jobs.on('event', on);
  });
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const known = ['serve', 'check', 'review', 'why', 'explain', 'snip', 'help'];
  const cmd = known.includes(args._[0]) ? args._.shift() : 'serve';
  if (cmd === 'help' || args.help) { console.log(HELP); return; }

  if (cmd === 'serve') {
    const app = new App();
    const repo = args._[0];
    if (repo || process.env.CR_OPEN_CWD !== '0') { try { await app.open(path.resolve(repo || '.')); } catch (e) { if (repo) throw e; } }
    await app.reopenRecent();
    let port = +(args.port || process.env.PORT || 4870);
    for (let tries = 0; ; tries++) {
      try { await app.listen(port); break; } catch (e) { if (e.code !== 'EADDRINUSE' || tries > 10) throw e; port++; }
    }
    const url = `http://localhost:${port}`;
    console.log(`Code Reviewer running at ${url}`);
    if (args.open !== false) openInBrowser(url);
    return;
  }

  if (cmd === 'snip') {
    const out = await snip({ port: +(args.port || 4870), clipboard: !!args.clipboard, question: args.question });
    console.log(out.found ? `Found in ${out.file}:${out.start}-${out.end} — explaining…` : 'Not found in open repositories — explaining the code alone…');
    return;
  }

  const jobs = new Jobs(2);
  if (cmd === 'explain') {
    const spec = args._.shift() || '';
    const m = spec.match(/^(.*):(\d+)(?:-(\d+))?$/);
    if (!m) throw new Error('Usage: code-reviewer explain <file>:<start>[-<end>]');
    const p = await Project.open(path.resolve(args._[0] || '.'), jobs);
    const r = await waitJob(jobs, p.explain({ file: m[1], start: +m[2], end: +(m[3] || m[2]), question: args.question }));
    console.log(p.store.get('explanations', r.explanationId).markdown);
    return;
  }

  const p = await Project.open(path.resolve(args._[0] || '.'), jobs);
  const target = args.target || WORKTREE;
  if (cmd === 'why') {
    await waitJob(jobs, p.generateWhy(target));
    for (const n of p.store.all('notes').filter((x) => x.target === target)) console.log(`\n## ${n.file || 'Overall'}${n.hunkId && n.hunkId !== 'summary' ? ` (hunk ${n.hunkId})` : ''}\n${n.why}`);
    return;
  }
  if (cmd === 'check') {
    const r = await waitJob(jobs, p.runStatic(target));
    const rev = p.store.get('reviews', r.reviewId);
    console.log(rev.output);
    for (const f of rev.findings) console.log(`- [${f.severity}] ${f.file || ''}${f.line ? `:${f.line}` : ''} ${f.title} (${f.checker})`);
    if (rev.findings.some((f) => f.severity === 'Blocker')) process.exitCode = 1;
    return;
  }
  if (cmd === 'review') {
    const r = await waitJob(jobs, p.runReview(args.kind || 'review', target));
    const rev = p.store.get('reviews', r.reviewId);
    console.log(rev.output);
    if (rev.findings.some((f) => f.severity === 'Blocker')) process.exitCode = 1;
  }
}

main().catch((e) => { console.error(`error: ${e.message}`); process.exit(2); });
