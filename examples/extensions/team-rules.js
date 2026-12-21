/**
 * Example extension. Copy to ~/.code-reviewer/extensions/ (all projects) or to
 * <repo>/.code-reviewer/extensions/ (one project; needs "trustProjectExtensions": true),
 * then press "Reload extensions" in Settings.
 */
export default {
  id: 'team-rules',
  name: 'Team rules (example)',
  description: 'Shows every contribution point: a checker, a comment type, a review kind and an exporter.',
  activate(api) {
    // 1. Offline checker that runs in auto-check mode.
    api.registerChecker({
      id: 'no-hardcoded-urls',
      name: 'Hard-coded URLs',
      description: 'Flags http(s) URLs added outside config files',
      run: ({ files }) => files
        .filter((f) => !/config|\.(md|json|ya?ml|xml)$/i.test(f.path))
        .flatMap((f) => f.hunks.flatMap((h) => h.lines
          .filter((l) => l.type === 'add' && /https?:\/\/(?!localhost)/.test(l.text))
          .map((l) => ({ severity: 'Minor', type: 'Maintainability', file: f.path, line: l.newNo, title: 'Hard-coded URL', problem: l.text.trim(), fix: 'Move it to configuration.' })))),
    });

    // 2. A comment type with an agent action.
    api.registerCommentType({
      id: 'perf', label: 'Performance', color: '#ef4444', icon: '⚡',
      description: 'Make this faster',
      action: 'rewrite',
      instruction: 'Optimise the selected code for speed and allocations without changing its results. Explain the complexity before/after in the summary.',
    });

    // 3. An extra AI review flavour (uses the reviewer skill with extra instructions).
    api.registerReviewKind({
      id: 'security',
      label: 'Security review',
      skill: 'reviewer',
      instructions: 'Focus only on security: injection, authn/authz, secrets, crypto, deserialization, SSRF, path traversal, unsafe defaults. Ignore style.',
    });

    // 4. Export format.
    api.registerExporter({
      id: 'csv-findings', name: 'Findings CSV', ext: 'csv', mime: 'text/csv',
      export: (d) => ['kind,severity,file,line,title', ...d.reviews.flatMap((r) => (r.findings || []).map((f) => [r.kind, f.severity, f.file, f.line, JSON.stringify(f.title || '')].join(',')))].join('\n'),
    });
  },
};
