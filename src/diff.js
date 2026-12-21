import { hash } from './util.js';

/**
 * Parse unified diff text (as produced by `git diff` / `git show`) into
 * structured files → hunks → lines. Each hunk gets a stable id so notes
 * and comments can be anchored to it.
 */
export function parseDiff(text) {
  const files = [];
  let file = null;
  let hunk = null;
  let oldNo = 0;
  let newNo = 0;

  const finishFile = () => { if (file) files.push(finalizeFile(file)); file = null; hunk = null; };

  for (const raw of text.split('\n')) {
    const line = raw.replace(/\r$/, '');
    if (line.startsWith('diff --git ')) {
      finishFile();
      const m = line.match(/^diff --git a\/(.*) b\/(.*)$/);
      file = { oldPath: m ? m[1] : null, newPath: m ? m[2] : null, status: 'modified', binary: false, hunks: [], additions: 0, deletions: 0 };
      continue;
    }
    if (!file) continue;
    if (!hunk || line.startsWith('@@')) {
      if (line.startsWith('new file mode')) { file.status = 'added'; continue; }
      if (line.startsWith('deleted file mode')) { file.status = 'deleted'; continue; }
      if (line.startsWith('rename from ')) { file.oldPath = line.slice(12); file.status = 'renamed'; continue; }
      if (line.startsWith('rename to ')) { file.newPath = line.slice(10); file.status = 'renamed'; continue; }
      if (line.startsWith('Binary files') || line.startsWith('GIT binary patch')) { file.binary = true; continue; }
      if (line.startsWith('--- ')) { const p = line.slice(4); file.oldPath = p === '/dev/null' ? null : p.replace(/^a\//, ''); continue; }
      if (line.startsWith('+++ ')) { const p = line.slice(4); file.newPath = p === '/dev/null' ? null : p.replace(/^b\//, ''); continue; }
    }
    const hm = line.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/);
    if (hm) {
      hunk = { oldStart: +hm[1], oldLines: hm[2] == null ? 1 : +hm[2], newStart: +hm[3], newLines: hm[4] == null ? 1 : +hm[4], section: hm[5] || '', header: line, lines: [] };
      file.hunks.push(hunk);
      oldNo = hunk.oldStart; newNo = hunk.newStart;
      continue;
    }
    if (!hunk) continue;
    const c = line[0];
    if (c === '+') { hunk.lines.push({ type: 'add', newNo: newNo++, text: line.slice(1) }); file.additions++; }
    else if (c === '-') { hunk.lines.push({ type: 'del', oldNo: oldNo++, text: line.slice(1) }); file.deletions++; }
    else if (c === ' ' || line === '') { if (line === '' && hunk.lines.length && remaining(hunk, oldNo, newNo) <= 0) continue; hunk.lines.push({ type: 'ctx', oldNo: oldNo++, newNo: newNo++, text: line.slice(1) }); }
    else if (c === '\\') { /* "\ No newline at end of file" */ }
  }
  finishFile();
  return files;
}

function remaining(h, oldNo, newNo) {
  return (h.oldStart + h.oldLines - oldNo) + (h.newStart + h.newLines - newNo);
}

function finalizeFile(f) {
  if (f.status === 'modified' && !f.oldPath) f.status = 'added';
  if (f.status === 'modified' && !f.newPath) f.status = 'deleted';
  f.path = f.newPath || f.oldPath;
  for (const h of f.hunks) {
    h.id = hash(`${f.path}\n${h.lines.filter((l) => l.type !== 'ctx').map((l) => l.type + l.text).join('\n')}`);
  }
  return f;
}

/** New-side line ranges touched by each file (for graph/symbol highlighting). */
export function changedRanges(files) {
  const out = {};
  for (const f of files) {
    const ranges = [];
    for (const h of f.hunks) {
      let start = null; let last = null;
      for (const l of h.lines) {
        const n = l.type === 'add' ? l.newNo : l.type === 'del' ? (last ?? h.newStart) : null;
        if (n != null) { if (start == null) start = n; last = n; }
      }
      if (start != null) ranges.push([start, Math.max(start, last)]);
    }
    out[f.path] = { status: f.status, ranges, oldPath: f.oldPath };
  }
  return out;
}

/** Render a parsed file back to unified-diff text (used for prompts). */
export function fileToPatch(f) {
  const out = [`--- ${f.oldPath ? `a/${f.oldPath}` : '/dev/null'}`, `+++ ${f.newPath ? `b/${f.newPath}` : '/dev/null'}`];
  for (const h of f.hunks) {
    out.push(`${h.header}   [hunk ${h.id}]`);
    for (const l of h.lines) out.push((l.type === 'add' ? '+' : l.type === 'del' ? '-' : ' ') + l.text);
  }
  return out.join('\n');
}
