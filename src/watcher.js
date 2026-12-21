import { WORKTREE } from './git.js';

/**
 * Auto-check: polls git (works on every OS and file system, no native watchers),
 * tells the UI when the repo changed, and — if enabled — runs the configured
 * checks on new commits and on working-tree edits.
 */
export class Watcher {
  constructor(project) { this.project = project; this.timer = null; this.debounce = null; this.last = null; }

  start() {
    const tick = async () => {
      try { await this.check(); } catch (e) { console.warn('[watcher]', e.message); }
      this.timer = setTimeout(tick, Math.max(1, this.project.settings().autoCheck.pollSec) * 1000);
    };
    tick();
  }

  stop() { clearTimeout(this.timer); clearTimeout(this.debounce); }

  async check() {
    const p = this.project;
    const fp = await p.git.fingerprint();
    if (!this.last) { this.last = fp; if (!p.store.state().lastHead) p.store.saveState({ lastHead: fp.head }); return; }
    const headChanged = fp.head !== this.last.head;
    const treeChanged = fp.worktree !== this.last.worktree;
    this.last = fp;
    if (!headChanged && !treeChanged) return;
    p.emit('repo', { headChanged });

    const auto = p.settings().autoCheck;
    if (headChanged && fp.head) {
      const prev = p.store.state().lastHead;
      p.store.saveState({ lastHead: fp.head });
      if (!auto.enabled) return;
      let commits = [];
      try { commits = await p.git.log({ limit: 10, ref: prev ? `${prev}..${fp.head}` : fp.head }); } catch { commits = await p.git.log({ limit: 1 }); }
      for (const c of commits.reverse()) {
        if (auto.onCommit.why) p.generateWhy(c.sha, { trigger: 'auto' });
        if (auto.onCommit.static) p.runStatic(c.sha, { trigger: 'auto' });
        if (auto.onCommit.review) p.runReview('review', c.sha, { trigger: 'auto' });
        if (auto.onCommit.qa) p.runReview('qa', c.sha, { trigger: 'auto' });
      }
    } else if (treeChanged && fp.dirty && auto.enabled) {
      clearTimeout(this.debounce);
      this.debounce = setTimeout(() => {
        const w = auto.onWorkingChanges;
        if (w.static) p.runStatic(WORKTREE, { trigger: 'auto' });
        if (w.review) p.runReview('review', WORKTREE, { trigger: 'auto' });
        if (w.qa) p.runReview('qa', WORKTREE, { trigger: 'auto' });
      }, auto.debounceSec * 1000);
    }
  }
}
