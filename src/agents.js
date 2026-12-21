import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { run, runStreaming } from './util.js';

const BUILTIN_SKILLS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'skills');

/** Logical skill slot → agent / skill name looked up on disk. */
export const SKILL_NAMES = {
  reviewer: 'code-reviewer',
  qa: 'qa-tester',
  explainer: 'code-explainer',
  why: 'change-explainer',
  rewriter: 'code-rewriter',
};

function stripFrontmatter(text) {
  const m = text.match(/^---\n([\s\S]*?)\n---\n?/);
  const meta = {};
  if (m) for (const line of m[1].split('\n')) { const i = line.indexOf(':'); if (i > 0) meta[line.slice(0, i).trim()] = line.slice(i + 1).trim(); }
  return { meta, body: m ? text.slice(m[0].length) : text };
}

/**
 * Resolve a skill. Your own Claude Code agents/skills win over the built-in
 * generic ones, so the app reviews the way your `code-reviewer` and
 * `qa-tester` agents do.
 */
export function loadSkill(slot, root, settings) {
  const name = SKILL_NAMES[slot] || slot;
  const configured = settings.skills?.[slot];
  const home = os.homedir();
  const candidates = [];
  if (configured && configured !== 'auto') candidates.push(path.resolve(root, configured.replace(/^~(?=$|\/)/, home)));
  candidates.push(
    path.join(root, '.claude', 'agents', `${name}.md`),
    path.join(root, '.claude', 'skills', name, 'SKILL.md'),
    path.join(home, '.claude', 'agents', `${name}.md`),
    path.join(home, '.claude', 'skills', name, 'SKILL.md'),
    path.join(BUILTIN_SKILLS, `${name}.md`),
  );
  for (const file of candidates) {
    if (fs.existsSync(file)) {
      const { meta, body } = stripFrontmatter(fs.readFileSync(file, 'utf8'));
      return { slot, name: meta.name || name, description: meta.description || '', source: file, builtin: file.startsWith(BUILTIN_SKILLS), body: body.trim() };
    }
  }
  return { slot, name, source: null, builtin: true, body: '' };
}

export function listSkills(root, settings) {
  return Object.keys(SKILL_NAMES).map((slot) => {
    const s = loadSkill(slot, root, settings);
    return { slot, name: s.name, description: s.description, source: s.source, builtin: s.builtin };
  });
}

// ───────────────────────────── providers ─────────────────────────────

function claudeCandidates(settings) {
  const home = os.homedir();
  const exe = process.platform === 'win32' ? 'claude.cmd' : 'claude';
  return [settings.claudePath, exe, path.join(home, '.claude', 'local', exe), path.join(home, '.local', 'bin', exe), '/opt/homebrew/bin/claude', '/usr/local/bin/claude'].filter(Boolean);
}

let claudeBinCache = null;
async function findClaude(settings) {
  if (claudeBinCache && claudeBinCache.key === settings.claudePath) return claudeBinCache.bin;
  let found = null;
  for (const c of claudeCandidates(settings)) {
    try { await run(c, ['--version'], { timeout: 15000 }); found = c; break; } catch { /* next */ }
  }
  claudeBinCache = { key: settings.claudePath, bin: found };
  return found;
}

/** Claude Code CLI in headless mode: the agent can read the repo itself (read-only tools). */
const claudeCli = {
  id: 'claude-cli',
  name: 'Claude Code CLI (headless, can read the repo)',
  async available(settings) { return !!(await findClaude(settings)); },
  async complete({ system, prompt, cwd, settings, onProgress }) {
    const bin = await findClaude(settings);
    if (!bin) throw new Error('Claude Code CLI not found. Install it or set "claudePath" in Settings.');
    const args = ['-p', '--output-format', 'json', '--append-system-prompt', system,
      '--allowedTools', 'Read,Grep,Glob,Bash(git log:*),Bash(git show:*),Bash(git diff:*),Bash(git blame:*),Bash(git status:*)'];
    if (settings.model) args.push('--model', settings.model);
    onProgress?.(`Running ${bin} -p …`);
    const out = await runStreaming(bin, args, { cwd, input: prompt, timeout: settings.agentTimeoutSec * 1000, onLine: (l) => onProgress?.(l) });
    try {
      const j = JSON.parse(out);
      if (j.is_error) throw new Error(j.result || 'Claude CLI returned an error');
      return j.result ?? out;
    } catch (e) {
      if (e instanceof SyntaxError) return out;
      throw e;
    }
  },
};

let sdkCache;
async function loadSdk() {
  if (sdkCache === undefined) {
    try { sdkCache = (await import('@anthropic-ai/sdk')).default; } catch { sdkCache = null; }
  }
  return sdkCache;
}

const FALLBACK_MODELS = new Set(['claude-fable-5-2', 'claude-fable-5-1', 'claude-opus-5-5', 'claude-opus-5', 'claude-sonnet-5-5']);

/** Claude API through the official SDK (reads ANTHROPIC_API_KEY / `ant auth login`). */
const anthropicApi = {
  id: 'anthropic-api',
  name: 'Claude API (Anthropic SDK)',
  async available() {
    if (!(await loadSdk())) return false;
    return !!(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN || fs.existsSync(path.join(os.homedir(), '.config', 'anthropic')));
  },
  async complete({ system, prompt, settings, onProgress }) {
    const Anthropic = await loadSdk();
    if (!Anthropic) throw new Error('Install the SDK first: npm install @anthropic-ai/sdk');
    const client = new Anthropic();
    const model = settings.model || 'claude-opus-5-5';
    const params = {
      model,
      max_tokens: 64000,
      thinking: { type: 'adaptive' },
      output_config: { effort: settings.effort || 'high' },
      system,
      messages: [{ role: 'user', content: prompt }],
    };
    if (FALLBACK_MODELS.has(model)) { params.betas = ['server-side-fallback-2026-07-01']; params.fallbacks = 'default'; }
    onProgress?.(`Calling ${model} …`);
    const stream = FALLBACK_MODELS.has(model) ? client.beta.messages.stream(params) : client.messages.stream(params);
    const msg = await stream.finalMessage();
    if (msg.stop_reason === 'refusal') throw new Error(`The model declined this request${msg.stop_details?.category ? ` (${msg.stop_details.category})` : ''}.`);
    const text = msg.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
    if (msg.stop_reason === 'max_tokens') return `${text}\n\n_(output was cut off at the token limit)_`;
    return text;
  },
};

export const BUILTIN_PROVIDERS = [claudeCli, anthropicApi];

export class AgentRunner {
  constructor(root, extensions) { this.root = root; this.extensions = extensions; }

  providers() { return [...BUILTIN_PROVIDERS, ...this.extensions.providers]; }

  async resolve(settings) {
    if (settings.provider === 'none') return null;
    const list = this.providers();
    if (settings.provider && settings.provider !== 'auto') return list.find((p) => p.id === settings.provider) || null;
    for (const p of list) { try { if (await p.available(settings)) return p; } catch { /* skip */ } }
    return null;
  }

  async status(settings) {
    const out = [];
    for (const p of this.providers()) { let ok = false; try { ok = !!(await p.available(settings)); } catch { /* no */ } out.push({ id: p.id, name: p.name, available: ok }); }
    const active = await this.resolve(settings);
    return { selected: settings.provider, active: active ? active.id : null, providers: out };
  }

  /** Run a skill. Returns null when no AI provider is configured (callers fall back to heuristics). */
  async ask({ slot, task, settings, onProgress, extraSystem = '' }) {
    const provider = await this.resolve(settings);
    if (!provider) return null;
    const skill = loadSkill(slot, this.root, settings);
    const system = [
      skill.body,
      '## Running inside the Code Reviewer app',
      'You are invoked by a code review application, not by a developer chat. You cannot ask follow-up questions.',
      'Tools may be limited to read-only repository access; if a source you would normally consult (Jira, Figma, WireMock, emulator) is unavailable, say which and continue with what you have.',
      'Never modify files. Follow the output format requested in the task exactly.',
      extraSystem,
    ].filter(Boolean).join('\n\n');
    const text = await provider.complete({ system, prompt: task, cwd: this.root, settings, onProgress });
    return { text, provider: provider.id, skill: { name: skill.name, source: skill.source } };
  }
}
