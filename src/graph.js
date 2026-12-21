import fs from 'node:fs';
import path from 'node:path';
import { globToRegex } from './util.js';

const IDENT = /[A-Za-z_$][\w$]*/g;
const STOP = new Set(['this', 'self', 'super', 'return', 'function', 'class', 'const', 'let', 'var', 'new', 'null', 'true', 'false', 'none', 'None', 'True', 'False', 'if', 'else', 'for', 'while', 'when', 'val', 'fun', 'def', 'import', 'from', 'export', 'default', 'public', 'private', 'protected', 'static', 'final', 'override', 'async', 'await', 'String', 'Int', 'Boolean', 'List', 'Map', 'Object', 'Unit', 'void', 'int', 'string', 'bool', 'main', 'init', 'get', 'set', 'run', 'test', 'value', 'data', 'type', 'name', 'id']);

/** Compute end lines for symbols using brace matching or indentation. */
function computeEnds(lines, symbols, style) {
  for (const s of symbols) {
    if (s.end) continue;
    const i0 = s.line - 1;
    if (style === 'indent') {
      const indent = (lines[i0].match(/^\s*/) || [''])[0].length;
      let end = i0;
      for (let i = i0 + 1; i < lines.length; i++) {
        const l = lines[i];
        if (!l.trim()) continue;
        if ((l.match(/^\s*/) || [''])[0].length <= indent) break;
        end = i;
      }
      s.end = end + 1;
    } else {
      let depth = 0; let opened = false; let end = i0;
      outer: for (let i = i0; i < Math.min(lines.length, i0 + 5000); i++) {
        const l = lines[i].replace(/(["'`])(?:\\.|(?!\1).)*\1/g, '""').replace(/\/\/.*$/, '');
        for (const ch of l) {
          if (ch === '{') { depth++; opened = true; } else if (ch === '}') { depth--; if (opened && depth <= 0) { end = i; break outer; } }
        }
        end = i;
        if (!opened && i > i0 + 3) { end = i0; break; } // declaration without a body
      }
      s.end = end + 1;
    }
  }
}

/**
 * Builds a language-agnostic "logic graph" of a repository:
 *  - file nodes with import edges (resolved through language extensions),
 *  - symbol nodes (classes/functions) with reference edges,
 *  - an overlay of what changed in the selected target.
 */
export class GraphBuilder {
  constructor(root, git, extensions) {
    this.root = root; this.git = git; this.extensions = extensions; this.cache = new Map();
  }

  parseFile(file) {
    const lang = this.extensions.languageFor(file);
    if (!lang) return null;
    const abs = path.join(this.root, file);
    let st; try { st = fs.statSync(abs); } catch { return null; }
    if (st.size > 1_500_000) return null;
    const c = this.cache.get(file);
    if (c && c.mtime === st.mtimeMs) return c.parsed;
    const src = fs.readFileSync(abs, 'utf8');
    let parsed;
    try { parsed = lang.parse(src, file) || {}; } catch (e) { parsed = { error: e.message }; }
    const lines = src.split('\n');
    parsed.imports ||= []; parsed.symbols ||= []; parsed.moduleKeys ||= [];
    parsed.symbols.sort((a, b) => a.line - b.line);
    computeEnds(lines, parsed.symbols, lang.blockStyle || 'braces');
    // identifiers referenced inside each symbol body
    for (const s of parsed.symbols) {
      const body = lines.slice(s.line, s.end).join('\n').replace(/\/\/.*$|#.*$/gm, '');
      s.refs = [...new Set(body.match(IDENT) || [])].filter((t) => t.length > 2 && !STOP.has(t) && t !== s.name);
    }
    parsed.lang = lang.id; parsed.loc = lines.length;
    this.cache.set(file, { mtime: st.mtimeMs, parsed });
    return parsed;
  }

  async build({ changes, settings }) {
    const ex = (settings.graph?.exclude || []).map(globToRegex);
    const all = (await this.git.listFiles()).filter((f) => !ex.some((r) => r.test(f)) && this.extensions.languageFor(f));
    const maxFiles = settings.graph?.maxFiles || 2500;
    const files = all.slice(0, maxFiles);
    const truncated = all.length > files.length;

    const parsed = new Map();
    for (const f of files) { const p = this.parseFile(f); if (p) parsed.set(f, p); }

    // module key index
    const keyMap = new Map();
    const addKey = (k, f) => { if (!k) return; if (!keyMap.has(k)) keyMap.set(k, new Set()); keyMap.get(k).add(f); };
    for (const [f, p] of parsed) {
      const noExt = f.replace(/\.[^./]+$/, '');
      addKey(noExt, f); addKey(noExt.replace(/\//g, '.'), f);
      addKey(`dir:${path.posix.dirname(f)}`, f);
      for (const k of p.moduleKeys) addKey(k, f);
    }
    const fileSet = new Set(parsed.keys());

    const resolve = (spec, from) => {
      const lang = this.extensions.languageFor(from);
      if (lang?.resolve) { const r = lang.resolve(spec, from, { fileSet, keyMap }); if (r) return [].concat(r).filter((x) => fileSet.has(x)); }
      const out = new Set();
      if (spec.startsWith('.') || spec.startsWith('/')) {
        const base = path.posix.normalize(path.posix.join(spec.startsWith('/') ? '' : path.posix.dirname(from), spec));
        const exts = lang?.extensions || [];
        for (const cand of [base, ...exts.map((e) => base + e), ...exts.map((e) => `${base}/index${e}`)]) if (fileSet.has(cand)) { out.add(cand); break; }
        return [...out];
      }
      const segs = spec.split('.');
      for (let n = segs.length; n > 0 && !out.size; n--) {
        const k = segs.slice(0, n).join('.');
        if (keyMap.has(k)) keyMap.get(k).forEach((f) => out.add(f));
      }
      if (!out.size && spec.includes('/')) {
        const parts = spec.split('/');
        for (let i = 0; i < parts.length && !out.size; i++) {
          const tail = parts.slice(i).join('/');
          for (const k of [tail, `dir:${tail}`]) if (keyMap.has(k)) [...keyMap.get(k)].slice(0, 12).forEach((f) => out.add(f));
        }
      }
      out.delete(from);
      return [...out];
    };

    const nodes = []; const edges = []; const edgeSet = new Set();
    const importsOf = new Map();
    for (const [f, p] of parsed) {
      const targets = new Set();
      for (const imp of p.imports) for (const t of resolve(imp.spec, f)) if (t !== f) targets.add(t);
      importsOf.set(f, targets);
      for (const t of targets) { const k = `${f}>${t}`; if (!edgeSet.has(k)) { edgeSet.add(k); edges.push({ from: f, to: t }); } }
    }

    // symbol reference edges
    const defs = new Map();
    for (const [f, p] of parsed) for (const s of p.symbols) { if (!defs.has(s.name)) defs.set(s.name, []); defs.get(s.name).push({ file: f, sym: s }); }
    const symbolEdges = [];
    for (const [f, p] of parsed) {
      const imported = importsOf.get(f);
      for (const s of p.symbols) {
        let count = 0;
        for (const ref of s.refs) {
          const d = defs.get(ref);
          if (!d || d.length > 6) continue;
          let targets = d.filter((x) => x.file === f && x.sym !== s);
          if (!targets.length) targets = d.filter((x) => imported.has(x.file));
          if (!targets.length && d.length === 1 && d[0].sym !== s) targets = d;
          for (const t of targets.slice(0, 3)) {
            if (t.sym.line >= s.line && t.sym.end <= s.end && t.file === f) continue; // nested child
            symbolEdges.push({ from: `${f}#${s.name}@${s.line}`, to: `${t.file}#${t.sym.name}@${t.sym.line}` });
            if (++count > 40) break;
          }
        }
      }
    }

    const changeMap = changes || {};
    for (const [f, p] of parsed) {
      const ch = changeMap[f];
      const symbols = p.symbols.map((s) => {
        const changed = !!ch && (ch.status === 'added' || ch.ranges.some(([a, b]) => a <= s.end && b >= s.line));
        return { id: `${f}#${s.name}@${s.line}`, name: s.name, kind: s.kind, line: s.line, end: s.end, changed };
      });
      nodes.push({ id: f, lang: p.lang, loc: p.loc, dir: path.posix.dirname(f), changed: ch ? ch.status : null, changedRanges: ch?.ranges || [], symbols });
    }
    for (const [f, ch] of Object.entries(changeMap)) {
      if (!parsed.has(f) && this.extensions.languageFor(f)) nodes.push({ id: f, lang: null, loc: 0, dir: path.posix.dirname(f), changed: ch.status, changedRanges: ch.ranges, symbols: [], ghost: true });
    }
    return { nodes, edges, symbolEdges, truncated, totalFiles: all.length };
  }

  /** The innermost symbol containing a line, plus who references it (for "explain"). */
  async context(file, start, end, settings) {
    const g = this.lastGraph || await this.build({ settings });
    this.lastGraph = g;
    const node = g.nodes.find((n) => n.id === file);
    if (!node) return null;
    const containing = node.symbols.filter((s) => s.line <= start && s.end >= end).sort((a, b) => (a.end - a.line) - (b.end - b.line))[0];
    const symId = containing?.id;
    const callers = symId ? g.symbolEdges.filter((e) => e.to === symId).map((e) => e.from).slice(0, 20) : [];
    const callees = symId ? g.symbolEdges.filter((e) => e.from === symId).map((e) => e.to).slice(0, 20) : [];
    const importers = g.edges.filter((e) => e.to === file).map((e) => e.from).slice(0, 20);
    const imports = g.edges.filter((e) => e.from === file).map((e) => e.to).slice(0, 20);
    return { symbol: containing || null, callers, callees, importers, imports };
  }
}
