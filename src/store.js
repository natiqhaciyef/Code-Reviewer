import fs from 'node:fs';
import path from 'node:path';
import { readJson, writeJson, deepMerge, uid, HOME_DIR } from './util.js';

export const DEFAULT_SETTINGS = {
  provider: 'auto', // auto | claude-cli | anthropic-api | none | <extension provider id>
  model: 'claude-opus-5-5',
  effort: 'high',
  claudePath: '',
  agentTimeoutSec: 900,
  maxDiffChars: 120000,
  skills: {
    // Agent/skill markdown used as the system prompt. 'auto' searches the project
    // and ~/.claude for agents/<name>.md or skills/<name>/SKILL.md, then the built-in.
    reviewer: 'auto',
    qa: 'auto',
    explainer: 'auto',
    why: 'auto',
    rewriter: 'auto',
  },
  autoCheck: {
    enabled: false,
    pollSec: 3,
    debounceSec: 8,
    onCommit: { why: true, static: true, review: false, qa: false },
    onWorkingChanges: { static: true, review: false, qa: false },
  },
  graph: {
    maxFiles: 2500,
    exclude: ['node_modules/**', 'build/**', 'dist/**', 'out/**', '.gradle/**', 'vendor/**', '**/*.min.js', '.code-reviewer/**', 'Pods/**', 'target/**', '.git/**'],
  },
  trustProjectExtensions: false,
  storeInProject: true,
};

/**
 * Per-project JSON storage. Review data lives next to the code
 * (<repo>/.code-reviewer/) so a team can commit and share notes, or in
 * ~/.code-reviewer/projects/<id>/ when storeInProject is false.
 */
export class Store {
  constructor(root, projectId) {
    this.root = root;
    this.globalFile = path.join(HOME_DIR, 'config.json');
    const local = readJson(path.join(root, '.code-reviewer', 'settings.json'), {});
    const inProject = local.storeInProject ?? readJson(this.globalFile, {}).storeInProject ?? true;
    this.dir = inProject ? path.join(root, '.code-reviewer') : path.join(HOME_DIR, 'projects', projectId);
    this.cache = new Map();
    fs.mkdirSync(this.dir, { recursive: true });
    const gi = path.join(this.dir, '.gitignore');
    if (!fs.existsSync(gi)) fs.writeFileSync(gi, 'cache/\n*.tmp\n');
  }

  file(name) { return path.join(this.dir, `${name}.json`); }

  /** Collections are cached, but re-read when another process (CLI, teammate's git pull) changed the file. */
  all(name) {
    let mtime = 0; try { mtime = fs.statSync(this.file(name)).mtimeMs; } catch { /* new */ }
    const c = this.cache.get(name);
    if (!c || c.mtime !== mtime) this.cache.set(name, { mtime, list: readJson(this.file(name), []) });
    return this.cache.get(name).list;
  }

  setAll(name, list) { this.all(name); this.cache.get(name).list = list; }

  save(name) {
    const list = this.all(name);
    writeJson(this.file(name), list);
    this.cache.set(name, { mtime: fs.statSync(this.file(name)).mtimeMs, list });
  }

  insert(name, item) {
    const rec = { id: uid(name.slice(0, 1)), createdAt: new Date().toISOString(), ...item };
    this.all(name).unshift(rec); this.save(name); return rec;
  }

  update(name, id, patch) {
    const rec = this.all(name).find((r) => r.id === id);
    if (!rec) throw Object.assign(new Error(`${name} ${id} not found`), { status: 404 });
    Object.assign(rec, typeof patch === 'function' ? patch(rec) || {} : patch, { updatedAt: new Date().toISOString() });
    this.save(name); return rec;
  }

  remove(name, id) {
    const list = this.all(name);
    const i = list.findIndex((r) => r.id === id);
    if (i >= 0) { list.splice(i, 1); this.save(name); }
  }

  get(name, id) { return this.all(name).find((r) => r.id === id); }

  /** Effective settings = defaults ← global (~/.code-reviewer/config.json) ← project. */
  settings() {
    return deepMerge(deepMerge(DEFAULT_SETTINGS, readJson(this.globalFile, {})), readJson(path.join(this.dir, 'settings.json'), {}));
  }

  saveSettings(patch, scope = 'project') {
    const file = scope === 'global' ? this.globalFile : path.join(this.dir, 'settings.json');
    writeJson(file, deepMerge(readJson(file, {}), patch));
    return this.settings();
  }

  state() { return readJson(path.join(this.dir, 'cache', 'state.json'), {}); }
  saveState(patch) { writeJson(path.join(this.dir, 'cache', 'state.json'), { ...this.state(), ...patch }); }
}
