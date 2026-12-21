/** Export a review (why-notes, comments, findings) for PRs, wikis or CI artifacts. */
export default {
  id: 'exporters',
  name: 'Exporters',
  description: 'Markdown and JSON export of a review.',
  activate(api) {
    api.registerExporter({
      id: 'markdown', name: 'Markdown report', ext: 'md', mime: 'text/markdown; charset=utf-8',
      export: (d) => {
        const out = [`# Code review — ${d.project}`, '', `**Target:** ${d.target === 'WORKTREE' ? 'working changes' : d.target}`, ''];
        for (const c of d.commits) out.push(`- \`${c.short}\` ${c.subject} — ${c.author}`);
        const overall = d.notes.filter((n) => !n.file);
        if (overall.length) { out.push('', '## Why'); for (const n of overall) out.push(n.why, ''); }
        out.push('', '## Files');
        for (const f of d.files) {
          out.push(`### ${f.path} (${f.status}, +${f.additions}/-${f.deletions})`);
          for (const n of d.notes.filter((x) => x.file === f.path)) out.push(`> **Why${n.hunkId ? ` (hunk ${n.hunkId})` : ''}:** ${n.why.replace(/\n/g, '\n> ')}`, '');
          for (const c of d.comments.filter((x) => x.file === f.path)) out.push(`- **[${c.type}] line ${c.line}** (${c.status}) ${c.author}: ${c.body}`);
        }
        for (const r of d.reviews) {
          out.push('', `## ${r.kind === 'qa' ? 'QA analysis' : r.kind === 'static' ? 'Static checks' : 'Review'} — ${r.createdAt.slice(0, 16)}${r.verdict ? ` — **${r.verdict}**` : ''}`, r.output || '');
          if (r.kind === 'static') for (const f of r.findings) out.push(`- [${f.severity}] ${f.file || ''}${f.line ? `:${f.line}` : ''} ${f.title}`);
        }
        return out.join('\n');
      },
    });
    api.registerExporter({ id: 'json', name: 'JSON', ext: 'json', mime: 'application/json', export: (d) => JSON.stringify(d, null, 2) });
  },
};
