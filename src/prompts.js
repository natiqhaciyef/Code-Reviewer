import { fileToPatch } from './diff.js';

export const FINDING_SCHEMA = `[{"severity":"Blocker|Major|Minor","type":"Crash|Bug|UI defect|Logic|Security|Performance|Maintainability|Test gap","file":"path/relative/to/repo","line":123,"title":"short title","expected":"what should happen and the source of that expectation","problem":"what is wrong","scenario":"input/state → wrong result","fix":"short concrete fix"}]`;

/** Serialize diff files for a prompt, telling the model (and the user) when something was left out. */
export function diffForPrompt(files, maxChars) {
  const parts = []; const omitted = []; let size = 0;
  for (const f of files) {
    if (f.binary) { omitted.push(`${f.path} (binary)`); continue; }
    const patch = fileToPatch(f);
    if (size + patch.length > maxChars) { omitted.push(`${f.path} (+${f.additions}/-${f.deletions})`); continue; }
    parts.push(patch); size += patch.length;
  }
  let text = parts.join('\n\n');
  if (omitted.length) text += `\n\n[Not included to stay within the size limit — read these files from the repository if you can: ${omitted.join(', ')}]`;
  return { text, omitted };
}

export function describeTarget(target, commits) {
  if (target === 'WORKTREE') return 'Uncommitted changes in the working tree (compared with HEAD, including untracked files).';
  if (target.includes('..')) return `All changes in the range ${target}.\nCommits:\n${commits.map((c) => `- ${c.short} ${c.subject} (${c.author})`).join('\n')}`;
  const c = commits[0];
  return c ? `Commit ${c.short} by ${c.author} on ${c.date}\nSubject: ${c.subject}\n${c.body ? `Body:\n${c.body}` : ''}` : `Commit ${target}`;
}

export function whyTask({ targetText, diffText }) {
  return `Explain WHY each change below was made — the intent and reasoning, not a restatement of what the diff does.
Use the commit message, ticket ids, surrounding code and repository history as evidence. When the reason is not knowable, give your best inference and mark it with "(inferred)".

## Target
${targetText}

## Diff (each hunk header ends with [hunk <id>])
${diffText}

## Output
Reply with only one \`\`\`json block:
{"summary":"one paragraph: why this change set exists","files":[{"path":"...","why":"why this file changed","hunks":[{"id":"<hunk id>","why":"why this specific hunk changed"}]}]}`;
}

export function reviewTask({ kind, targetText, diffText, notes, extraInstructions }) {
  const qa = kind === 'qa';
  return `${qa ? 'Act as the QA tester for the change below. Build the test plan from documentation and expected behaviour first, then look at the diff to find risky paths. You cannot run the app here: describe manual checks precisely and write automated test code in the report where useful.' : 'Review the change below as an independent code reviewer.'}
${extraInstructions || ''}

## Target
${targetText}
${notes ? `\n## Author's stated reasons (notes) — treat as claims to verify, not as truth\n${notes}\n` : ''}
## Diff (each hunk header ends with [hunk <id>])
${diffText}

## Output
Write your report in Markdown (follow the report format from your instructions).
Then end with exactly one \`\`\`json block containing:
${qa ? `{"testPlan":[{"case":"...","kind":"happy|edge|negative|regression|ui","automated":true,"steps":"...","expected":"..."}],"findings":${FINDING_SCHEMA},"verdict":"ready|needs changes"}` : `{"findings":${FINDING_SCHEMA},"verdict":"ready|needs changes"}`}
Use an empty findings array when nothing real was found. Line numbers refer to the NEW version of the file.`;
}

export function explainTask({ file, start, end, code, question, history, context }) {
  return `A developer selected this code and asks why it exists.
${question ? `Their question: "${question}"\n` : ''}
## Selection: ${file} lines ${start}-${end}
\`\`\`
${code}
\`\`\`

## Code structure around it
${context ? `Enclosing symbol: ${context.symbol ? `${context.symbol.kind} ${context.symbol.name} (lines ${context.symbol.line}-${context.symbol.end})` : 'none (top level)'}
Called / referenced by: ${context.callers.join(', ') || 'nothing found'}
Uses: ${context.callees.join(', ') || 'nothing found'}
File is imported by: ${context.importers.join(', ') || 'nothing found'}` : 'not available'}

## History of these lines (git blame → commits that introduced them)
${history.map((h) => `### ${h.sha.slice(0, 10)} — ${h.author}, ${h.date}\n${h.subject}\n${h.body || ''}\nLines: ${h.lines.join(', ')}\n${h.patch ? `Patch of this file in that commit:\n\`\`\`diff\n${h.patch}\n\`\`\`` : ''}`).join('\n\n') || 'No history (new or uncommitted code).'}

## Output (Markdown)
1. **Why it exists** — the problem this code solves and the reasoning behind its shape, backed by the history and callers above. Mark guesses as (inferred).
2. **How it works** — short walkthrough.
3. **What depends on it** — what breaks if it is removed or changed.
4. **Risks / smells** — only real ones.`;
}

export function rewriteTask({ comment, typeDef, file, numbered, windowNote }) {
  return `A reviewer left a "${typeDef?.label || comment.type}" comment and wants you to propose the code change.
${typeDef?.instruction ? `Comment type instruction: ${typeDef.instruction}\n` : ''}
## Comment on ${file} lines ${comment.line}-${comment.endLine || comment.line}
${comment.body}
${(comment.replies || []).map((r) => `- reply from ${r.author}: ${r.body}`).join('\n')}

## Current file ${file}${windowNote || ''} (line numbers prefixed)
${numbered}

## Output
Propose the smallest correct change. Reply with a short explanation, then exactly one \`\`\`json block:
{"summary":"what you changed and why","edits":[{"file":"${file}","startLine":10,"endLine":14,"replacement":"new text for lines 10-14 inclusive, without line-number prefixes"}]}
Rules: line numbers refer to the current file shown above; edits must not overlap; to insert without replacing, use endLine = startLine - 1; to delete, use an empty replacement. You may edit other files only if strictly necessary.`;
}
