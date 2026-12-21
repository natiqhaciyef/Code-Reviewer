/**
 * Comment types. Types with action: 'rewrite' get a "Send to agent" button:
 * the rewriter agent proposes a concrete change you can preview and apply.
 * Override or add types from your own extension with api.registerCommentType().
 */
export default {
  id: 'comment-types',
  name: 'Comment types',
  description: 'Note, question, bug, change request, rewrite logic, refactor, needs test, explain.',
  activate(api) {
    const t = (id, label, color, icon, description, extra = {}) => api.registerCommentType({ id, label, color, icon, description, ...extra });
    t('note', 'Note', '#64748b', '✎', 'A plain remark, no action expected.');
    t('question', 'Question', '#0ea5e9', '?', 'Ask the author (or the agent) something.');
    t('bug', 'Bug', '#dc2626', '✖', 'Something is wrong here.', { action: 'rewrite', instruction: 'Fix the bug described in the comment with the smallest safe change. Do not change unrelated behaviour.' });
    t('change-request', 'Change request', '#f59e0b', '⇄', 'Ask for a specific change.', { action: 'rewrite', instruction: 'Implement exactly the change the reviewer asks for.' });
    t('rewrite-logic', 'Rewrite logic', '#a855f7', '↻', 'The logic should be re-written in a different way.', { action: 'rewrite', instruction: 'Rewrite the selected logic as the reviewer describes. Keep the public behaviour and signatures unless the comment says otherwise; keep the code style of the file.' });
    t('refactor', 'Refactor', '#14b8a6', '⌘', 'Improve structure without changing behaviour.', { action: 'rewrite', instruction: 'Refactor without changing behaviour: no new features, same inputs and outputs.' });
    t('needs-test', 'Needs test', '#22c55e', '✓', 'Add or extend tests for this code.', { action: 'rewrite', instruction: 'Write the missing test(s) for the selected code in the project\'s existing test style and location. Edit test files only.' });
    t('explain', 'Explain / document', '#6366f1', 'ℹ', 'Ask for a doc comment or clarification in code.', { action: 'rewrite', instruction: 'Add a concise doc comment that explains why this code exists and any non-obvious constraint. Do not change logic.' });
  },
};
