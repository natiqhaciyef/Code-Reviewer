/**
 * Fast, offline checks run on the ADDED lines of a change. They run in auto-check
 * mode without any AI provider. Add your own with api.registerChecker().
 */

const addedLines = (files) => files.flatMap((f) => f.hunks.flatMap((h) => h.lines.filter((l) => l.type === 'add').map((l) => ({ file: f.path, line: l.newNo, text: l.text }))));

const lineRule = (id, name, description, severity, test, title, fix, filter = () => true) => ({
  id, name, description,
  run: ({ files }) => addedLines(files).filter((l) => filter(l.file) && test(l.text)).slice(0, 200)
    .map((l) => ({ severity, type: 'Maintainability', file: l.file, line: l.line, title, problem: l.text.trim().slice(0, 200), fix })),
});

const isCode = (f) => !/\.(md|txt|rst|adoc|lock|svg|csv)$/i.test(f);

export default {
  id: 'static-checks',
  name: 'Static checks',
  description: 'Secrets, merge-conflict markers, debug output, TODOs, non-null assertions, oversized changes.',
  activate(api) {
    api.registerChecker(lineRule('conflict-markers', 'Merge conflict markers', 'Left-over <<<<<<< / >>>>>>> markers', 'Blocker',
      (t) => /^(<{7}|>{7}|={7})( |$)/.test(t), 'Merge conflict marker committed', 'Resolve the conflict and remove the markers.'));

    api.registerChecker({
      id: 'secrets', name: 'Possible secrets', description: 'API keys, private keys and passwords in added lines',
      run: ({ files }) => {
        const rules = [
          [/-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/, 'Private key'],
          [/\bAKIA[0-9A-Z]{16}\b/, 'AWS access key'],
          [/\bsk-(?:ant-)?[A-Za-z0-9_-]{20,}/, 'API secret key'],
          [/\bgh[pousr]_[A-Za-z0-9]{30,}/, 'GitHub token'],
          [/\bxox[baprs]-[A-Za-z0-9-]{10,}/, 'Slack token'],
          [/AIza[0-9A-Za-z_-]{35}/, 'Google API key'],
          [/(?:password|passwd|secret|api[_-]?key|token)\s*[:=]\s*["'][^"'\s]{8,}["']/i, 'Hard-coded credential'],
        ];
        const out = [];
        for (const l of addedLines(files)) for (const [re, what] of rules) if (re.test(l.text)) { out.push({ severity: 'Blocker', type: 'Security', file: l.file, line: l.line, title: `${what} in source`, problem: 'A secret-looking value was added. (Value hidden.)', fix: 'Remove it, rotate the secret, and load it from configuration or a secret store.' }); break; }
        return out;
      },
    });

    api.registerChecker(lineRule('debug-output', 'Debug output', 'console.log / print / println / Log.d / debugger left in code', 'Minor',
      (t) => /\b(console\.(log|debug)|debugger;|System\.out\.print|printStackTrace\(\)|Log\.[dv]\(|NSLog\(|fmt\.Print(ln|f)?\(|var_dump\(|dd\()/.test(t) || /^\s*print\(/.test(t),
      'Debug output left in code', 'Use the project logger or remove it.', (f) => isCode(f) && !/(test|spec|scripts?|bin)\//i.test(f)));

    api.registerChecker(lineRule('todo', 'New TODO / FIXME', 'Added TODO, FIXME, HACK or XXX markers', 'Minor',
      (t) => /\b(TODO|FIXME|HACK|XXX)\b/.test(t), 'New TODO/FIXME added', 'Link it to a ticket or finish the work before merging.', isCode));

    api.registerChecker(lineRule('force-unwrap', 'Non-null assertions', 'Kotlin `!!` / Swift force unwrap / TS non-null assertion on member access', 'Major',
      (t) => /[\w)\]]!!(?=[.\s),;]|$)/.test(t) || /[\w)\]]!\.(?=\w)/.test(t),
      'Non-null assertion can crash at runtime', 'Handle the null case explicitly (?.let, guard, early return, default).',
      (f) => /\.(kt|kts|swift|ts|tsx)$/.test(f)));

    api.registerChecker(lineRule('empty-catch', 'Swallowed exceptions', 'Empty catch blocks', 'Major',
      (t) => /catch\s*(\([^)]*\))?\s*\{\s*\}/.test(t) || /except[^:]*:\s*pass\s*$/.test(t), 'Exception is swallowed silently', 'Log or handle the error, or comment why ignoring it is safe.'));

    api.registerChecker({
      id: 'large-change', name: 'Large change', description: 'Warns when a change is too big to review well',
      run: ({ files }) => {
        const out = [];
        const total = files.reduce((s, f) => s + f.additions + f.deletions, 0);
        if (total > 1500) out.push({ severity: 'Minor', type: 'Maintainability', title: `Very large change (${total} lines)`, problem: 'Large changes hide bugs from reviewers.', fix: 'Split into smaller, focused commits or PRs.' });
        for (const f of files) if (f.additions > 800) out.push({ severity: 'Minor', type: 'Maintainability', file: f.path, line: 1, title: `Large file change (+${f.additions})`, problem: 'Hard to review in one pass.', fix: 'Consider splitting this file or the change.' });
        return out;
      },
    });
  },
};
