import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { HOME_DIR } from './util.js';

const BUILTIN_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'extensions');

/**
 * Extension registry. An extension is a JS module (file or folder with index.js)
 * exporting `default { id, name, description, activate(api) }`.
 *
 * Contribution points (see README "Writing extensions"):
 *   api.registerLanguage({ id, extensions, parse(src, file) → { imports, symbols, moduleKeys } })
 *   api.registerChecker({ id, name, description, run(ctx) → findings[] })
 *   api.registerCommentType({ id, label, color, icon, description, action?: 'rewrite', instruction? })
 *   api.registerProvider({ id, name, available(settings) → bool|Promise, complete(req) → Promise<string> })
 *   api.registerExporter({ id, name, mime, ext, export(ctx) → string })
 *   api.registerReviewKind({ id, label, skill, instructions })   // extra AI review flavours
 */
export class Extensions {
  constructor() {
    this.loaded = [];
    this.languages = [];
    this.checkers = [];
    this.commentTypes = [];
    this.providers = [];
    this.exporters = [];
    this.reviewKinds = [];
    this.errors = [];
  }

  api(ext) {
    const tag = (o) => ({ ...o, extension: ext.id });
    return {
      registerLanguage: (l) => { this.languages.push(tag(l)); ext.contributes.push(`language:${l.id}`); },
      registerChecker: (c) => { this.checkers.push(tag(c)); ext.contributes.push(`checker:${c.id}`); },
      registerCommentType: (t) => { this.commentTypes = this.commentTypes.filter((x) => x.id !== t.id); this.commentTypes.push(tag(t)); ext.contributes.push(`comment-type:${t.id}`); },
      registerProvider: (p) => { this.providers.push(tag(p)); ext.contributes.push(`provider:${p.id}`); },
      registerExporter: (e) => { this.exporters.push(tag(e)); ext.contributes.push(`exporter:${e.id}`); },
      registerReviewKind: (k) => { this.reviewKinds.push(tag(k)); ext.contributes.push(`review-kind:${k.id}`); },
      log: (...a) => console.log(`[ext:${ext.id}]`, ...a),
    };
  }

  async loadDir(dir, source) {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir).sort()) {
      const p = path.join(dir, entry);
      let file = null;
      if (entry.endsWith('.js') || entry.endsWith('.mjs')) file = p;
      else if (fs.existsSync(path.join(p, 'index.js'))) file = path.join(p, 'index.js');
      if (!file) continue;
      try {
        const mod = (await import(pathToFileURL(file).href)).default;
        if (!mod || typeof mod.activate !== 'function') throw new Error('module must export default { id, activate(api) }');
        const ext = { id: mod.id || entry, name: mod.name || entry, description: mod.description || '', source, file, contributes: [] };
        await mod.activate(this.api(ext));
        this.loaded.push(ext);
      } catch (e) {
        this.errors.push({ file, error: e.message });
        console.warn(`[extensions] failed to load ${file}: ${e.message}`);
      }
    }
  }

  /** Load built-in, user (~/.code-reviewer/extensions) and optionally project extensions. */
  static async load(root, settings) {
    const ex = new Extensions();
    await ex.loadDir(BUILTIN_DIR, 'built-in');
    await ex.loadDir(path.join(HOME_DIR, 'extensions'), 'user');
    if (settings.trustProjectExtensions) await ex.loadDir(path.join(root, '.code-reviewer', 'extensions'), 'project');
    return ex;
  }

  languageFor(file) {
    const lower = file.toLowerCase();
    return this.languages.find((l) => l.extensions.some((e) => lower.endsWith(e)));
  }

  summary() {
    return {
      extensions: this.loaded.map(({ id, name, description, source, contributes }) => ({ id, name, description, source, contributes })),
      errors: this.errors,
      commentTypes: this.commentTypes.map(({ id, label, color, icon, description, action }) => ({ id, label, color, icon, description, action: action || null })),
      checkers: this.checkers.map(({ id, name, description }) => ({ id, name, description })),
      languages: this.languages.map(({ id, extensions }) => ({ id, extensions })),
      providers: this.providers.map(({ id, name }) => ({ id, name })),
      exporters: this.exporters.map(({ id, name, ext }) => ({ id, name, ext })),
      reviewKinds: this.reviewKinds.map(({ id, label }) => ({ id, label })),
    };
  }
}
