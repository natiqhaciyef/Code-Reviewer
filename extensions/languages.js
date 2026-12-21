/**
 * Built-in language support for the logic graph. Regex-based on purpose:
 * fast, dependency-free and good enough to map structure in any project.
 * Add a language by registering { id, extensions, blockStyle, parse(src, file) }.
 */

function scan(src, rules) {
  const lines = src.split('\n');
  const imports = []; const symbols = [];
  let inBlock = false;
  lines.forEach((raw, i) => {
    let line = raw;
    if (rules.blockComment) {
      if (inBlock) { if (line.includes(rules.blockComment[1])) { inBlock = false; } return; }
      if (line.trim().startsWith(rules.blockComment[0]) && !line.includes(rules.blockComment[1], line.indexOf(rules.blockComment[0]) + 2)) { inBlock = true; return; }
    }
    if (rules.lineComment && line.trim().startsWith(rules.lineComment)) return;
    for (const re of rules.imports || []) {
      re.lastIndex = 0; let m;
      while ((m = re.exec(line))) { imports.push({ spec: m[1], line: i + 1 }); if (!re.global) break; }
    }
    for (const [re, kind] of rules.symbols || []) {
      const m = line.match(re);
      if (m && m[1] && !(rules.skip || []).includes(m[1])) { symbols.push({ name: m[1], kind, line: i + 1 }); break; }
    }
  });
  return { imports, symbols };
}

const KW = ['if', 'for', 'while', 'switch', 'catch', 'return', 'function', 'else', 'with', 'when', 'try'];

export default {
  id: 'languages',
  name: 'Language support',
  description: 'Imports and symbols for JS/TS, Python, Kotlin, Java, Swift, Go, Dart, C#, Rust, PHP, Ruby, C/C++.',
  activate(api) {
    api.registerLanguage({
      id: 'javascript', extensions: ['.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx', '.vue', '.svelte'],
      parse: (src) => scan(src, {
        lineComment: '//', blockComment: ['/*', '*/'], skip: KW,
        imports: [/\bfrom\s+['"]([^'"]+)['"]/g, /\bimport\s+['"]([^'"]+)['"]/g, /\brequire\(\s*['"]([^'"]+)['"]\s*\)/g, /\bimport\(\s*['"]([^'"]+)['"]\s*\)/g],
        symbols: [
          [/^\s*(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/, 'class'],
          [/^\s*(?:export\s+)?(?:declare\s+)?(?:interface|type|enum)\s+([A-Za-z_$][\w$]*)/, 'type'],
          [/^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/, 'function'],
          [/^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s+)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*(?::[^=]+)?=>/, 'function'],
          [/^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?function/, 'function'],
          [/^\s+(?:(?:public|private|protected|static|async|readonly|override|get|set)\s+)*([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*(?::\s*[^{]+)?\{\s*$/, 'method'],
        ],
      }),
    });

    api.registerLanguage({
      id: 'python', extensions: ['.py'], blockStyle: 'indent',
      parse: (src, file) => {
        const r = scan(src, {
          lineComment: '#',
          imports: [/^\s*from\s+([.\w]+)\s+import/, /^\s*import\s+([\w.]+)/],
          symbols: [[/^\s*class\s+(\w+)/, 'class'], [/^\s*(?:async\s+)?def\s+(\w+)/, 'function']],
        });
        const dir = file.split('/').slice(0, -1);
        r.imports = r.imports.map((imp) => {
          const m = imp.spec.match(/^(\.+)(.*)$/);
          if (!m) return imp;
          const up = dir.slice(0, dir.length - (m[1].length - 1));
          return { ...imp, spec: [...up, ...m[2].split('.').filter(Boolean)].join('.') };
        });
        const mod = file.replace(/\.py$/, '').replace(/\/__init__$/, '').split('/');
        r.moduleKeys = mod.map((_, i) => mod.slice(i).join('.'));
        return r;
      },
    });

    const jvmModuleKeys = (src, file, ext) => {
      const pkg = (src.match(/^\s*package\s+([\w.]+)/m) || [])[1];
      const base = file.split('/').pop().replace(ext, '');
      const keys = pkg ? [`${pkg}.${base}`, pkg] : [base];
      for (const m of src.matchAll(/^\s*(?:(?:public|private|internal|data|sealed|abstract|open|enum|inner|value|annotation)\s+)*(?:class|interface|object)\s+(\w+)/gm)) if (pkg) keys.push(`${pkg}.${m[1]}`);
      for (const m of src.matchAll(/^(?:(?:public|private|internal|inline|suspend)\s+)*fun\s+(?:<[^>]+>\s*)?(?:[\w.]+\.)?(\w+)\s*\(/gm)) if (pkg) keys.push(`${pkg}.${m[1]}`);
      return keys;
    };

    api.registerLanguage({
      id: 'kotlin', extensions: ['.kt', '.kts'],
      parse: (src, file) => ({
        ...scan(src, {
          lineComment: '//', blockComment: ['/*', '*/'], skip: KW,
          imports: [/^\s*import\s+([\w.]+)/],
          symbols: [
            [/^\s*(?:@\w+(?:\([^)]*\))?\s+)*(?:(?:public|private|internal|protected|data|sealed|abstract|open|enum|inner|value|annotation|expect|actual)\s+)*(?:class|interface|object)\s+(\w+)/, 'class'],
            [/^\s*(?:@\w+(?:\([^)]*\))?\s+)*(?:(?:public|private|internal|protected|override|open|abstract|suspend|inline|operator|infix|tailrec|expect|actual)\s+)*fun\s+(?:<[^>]+>\s*)?(?:[\w.<>?]+\.)?(\w+)\s*\(/, 'function'],
          ],
        }),
        moduleKeys: jvmModuleKeys(src, file, /\.kts?$/),
      }),
    });

    api.registerLanguage({
      id: 'java', extensions: ['.java', '.groovy', '.scala'],
      parse: (src, file) => ({
        ...scan(src, {
          lineComment: '//', blockComment: ['/*', '*/'], skip: KW,
          imports: [/^\s*import\s+(?:static\s+)?([\w.]+)/],
          symbols: [
            [/^\s*(?:@\w+\s+)*(?:(?:public|private|protected|static|final|abstract|sealed)\s+)*(?:class|interface|enum|record|object|trait)\s+(\w+)/, 'class'],
            [/^\s*(?:@\w+\s+)*(?:(?:public|private|protected|static|final|abstract|synchronized|native|default)\s+)+(?:<[^>]+>\s*)?[\w<>[\],.? ]+\s+(\w+)\s*\(/, 'method'],
            [/^\s*def\s+(\w+)/, 'function'],
          ],
        }),
        moduleKeys: jvmModuleKeys(src, file, /\.(java|groovy|scala)$/),
      }),
    });

    api.registerLanguage({
      id: 'swift', extensions: ['.swift'],
      parse: (src, file) => ({
        ...scan(src, {
          lineComment: '//', blockComment: ['/*', '*/'], skip: KW,
          imports: [/^\s*import\s+(\w+)/],
          symbols: [
            [/^\s*(?:@\w+\s+)*(?:(?:public|private|internal|fileprivate|open|final)\s+)*(?:class|struct|enum|protocol|extension|actor)\s+(\w+)/, 'class'],
            [/^\s*(?:@\w+\s+)*(?:(?:public|private|internal|fileprivate|open|static|override|mutating|final|class)\s+)*func\s+(\w+)/, 'function'],
          ],
        }),
        moduleKeys: [file.split('/').pop().replace('.swift', '')],
      }),
    });

    api.registerLanguage({
      id: 'go', extensions: ['.go'],
      parse: (src, file) => {
        const imports = [];
        const lines = src.split('\n'); let inImport = false;
        lines.forEach((l, i) => {
          if (/^import\s*\(/.test(l)) { inImport = true; return; }
          if (inImport) { if (/^\)/.test(l)) { inImport = false; return; } const m = l.match(/"([^"]+)"/); if (m) imports.push({ spec: m[1], line: i + 1 }); return; }
          const m = l.match(/^import\s+(?:\w+\s+)?"([^"]+)"/); if (m) imports.push({ spec: m[1], line: i + 1 });
        });
        const { symbols } = scan(src, { lineComment: '//', symbols: [[/^func\s+(?:\([^)]*\)\s*)?(\w+)/, 'function'], [/^type\s+(\w+)\s+(?:struct|interface)/, 'class']] });
        return { imports, symbols, moduleKeys: [`dir:${file.split('/').slice(0, -1).join('/')}`] };
      },
      resolve: (spec, from, { keyMap }) => {
        const parts = spec.split('/');
        for (let i = 0; i < parts.length; i++) { const k = `dir:${parts.slice(i).join('/')}`; if (keyMap.has(k)) return [...keyMap.get(k)].slice(0, 12); }
        return null;
      },
    });

    api.registerLanguage({
      id: 'dart', extensions: ['.dart'],
      parse: (src) => scan(src, {
        lineComment: '//', blockComment: ['/*', '*/'], skip: KW,
        imports: [/^\s*(?:import|export|part)\s+['"](?:package:[^/]+\/)?([^'"]+)['"]/],
        symbols: [[/^\s*(?:abstract\s+)?(?:class|mixin|enum|extension)\s+(\w+)/, 'class'], [/^\s*(?:static\s+)?(?:Future<[^>]*>|void|[\w<>?]+)\s+(\w+)\s*\([^)]*\)\s*(?:async\s*)?\{/, 'function']],
      }),
      resolve: (spec, from, { fileSet }) => {
        if (spec.startsWith('dart:')) return [];
        const dir = from.split('/').slice(0, -1).join('/');
        const cands = [spec, `lib/${spec}`, `${dir}/${spec}`];
        return cands.filter((c) => fileSet.has(c));
      },
    });

    api.registerLanguage({
      id: 'csharp', extensions: ['.cs'],
      parse: (src, file) => ({
        ...scan(src, {
          lineComment: '//', blockComment: ['/*', '*/'], skip: KW,
          imports: [/^\s*using\s+(?:static\s+)?([\w.]+)\s*;/],
          symbols: [
            [/^\s*(?:\[[^\]]*\]\s*)*(?:(?:public|private|protected|internal|static|sealed|abstract|partial)\s+)*(?:class|interface|struct|enum|record)\s+(\w+)/, 'class'],
            [/^\s*(?:(?:public|private|protected|internal|static|virtual|override|async|abstract)\s+)+[\w<>[\],?]+\s+(\w+)\s*\(/, 'method'],
          ],
        }),
        moduleKeys: [(src.match(/^\s*namespace\s+([\w.]+)/m) || [])[1]].filter(Boolean),
      }),
    });

    api.registerLanguage({
      id: 'rust', extensions: ['.rs'],
      parse: (src) => scan(src, {
        lineComment: '//', skip: KW,
        imports: [/^\s*use\s+(?:crate::)?([\w:]+)/, /^\s*(?:pub\s+)?mod\s+(\w+)\s*;/],
        symbols: [[/^\s*(?:pub(?:\([^)]*\))?\s+)?(?:struct|enum|trait|impl(?:<[^>]*>)?)\s+(\w+)/, 'class'], [/^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+(\w+)/, 'function']],
      }),
      resolve: (spec, from, { fileSet }) => {
        const p = spec.split('::'); const dir = from.split('/').slice(0, -1).join('/');
        const out = [];
        for (let n = p.length; n > 0; n--) for (const base of [`src/${p.slice(0, n).join('/')}`, `${dir}/${p.slice(0, n).join('/')}`]) for (const c of [`${base}.rs`, `${base}/mod.rs`]) if (fileSet.has(c)) out.push(c);
        return out.slice(0, 1);
      },
    });

    api.registerLanguage({
      id: 'php', extensions: ['.php'],
      parse: (src) => scan(src, {
        lineComment: '//', blockComment: ['/*', '*/'], skip: KW,
        imports: [/^\s*use\s+([\w\\]+)/, /(?:require|include)(?:_once)?\s*\(?\s*['"]([^'"]+)['"]/],
        symbols: [[/^\s*(?:abstract\s+|final\s+)?(?:class|interface|trait|enum)\s+(\w+)/, 'class'], [/^\s*(?:(?:public|private|protected|static)\s+)*function\s+(\w+)/, 'function']],
      }),
    });

    api.registerLanguage({
      id: 'ruby', extensions: ['.rb'], blockStyle: 'indent',
      parse: (src) => scan(src, {
        lineComment: '#',
        imports: [/^\s*require(?:_relative)?\s+['"]([^'"]+)['"]/],
        symbols: [[/^\s*(?:class|module)\s+([\w:]+)/, 'class'], [/^\s*def\s+(?:self\.)?(\w+[?!]?)/, 'function']],
      }),
    });

    api.registerLanguage({
      id: 'c-cpp', extensions: ['.c', '.h', '.cc', '.cpp', '.hpp', '.m', '.mm'],
      parse: (src) => scan(src, {
        lineComment: '//', blockComment: ['/*', '*/'], skip: KW,
        imports: [/^\s*#\s*(?:include|import)\s+"([^"]+)"/],
        symbols: [[/^\s*(?:class|struct)\s+(\w+)\s*(?::[^{]*)?\{?\s*$/, 'class'], [/^[\w:*&<>\s]+?\b(\w+)\s*\([^;]*\)\s*(?:const\s*)?\{?\s*$/, 'function']],
      }),
    });
  },
};
