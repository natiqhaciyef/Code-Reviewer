# Code Reviewer

A local, platform-independent review app for **any git project**. For each change it shows:

- **What changed.** Diffs of working changes, any commit, or a `base..head` range.
- **Why it changed.** "Why" notes per change, per file and per hunk. They are stored as review notes, **not** as code comments. They come from the commit message and ticket ids, from an AI change-explainer, or are written by you.
- **Where it sits in the logic.** A graph of modules → files → functions/classes, with the changed parts highlighted.
- **Is it right.** Your own `code-reviewer` and `qa-tester` Claude Code agents, plus fast offline static checks. You can run them manually or automatically (auto-check).
- **What to do about it.** Typed comments (bug, change request, rewrite logic, refactor, needs test…). Actionable types are sent to an agent, which proposes a concrete edit that you preview and apply.
- **Why does this code exist?** In *Explore & explain*, search the code, select any lines and ask. The agent answers from `git blame`, the commits that introduced the lines, and the callers in the logic graph.

It needs only **Node 18+ and git**, and runs on macOS, Linux and Windows. It has no build step and no required npm dependencies.

## Run

```bash
node bin/code-reviewer.js serve /path/to/any/repo      # opens http://localhost:4870
```

You can open more repositories from the UI ("Open…"). Review data is stored in `<repo>/.code-reviewer/` (notes, comments, reviews, explanations, settings), so a team can commit and share it. To keep it in `~/.code-reviewer/projects/` instead, set `"storeInProject": false`.

### Desktop app and the global "analyze selection" hotkey

Select code in **any** app (IDE, browser, PDF, a screen share) and press the hotkey. Code Reviewer finds the file and lines in your open repositories, even when spacing or indentation differ, and explains why that code exists. If the code is not in any open repository, it explains the code on its own.

| OS | Install | Hotkey |
|---|---|---|
| macOS | `./desktop/macos/build.sh --install` → **~/Applications/Code Reviewer.app** (Dock + menu-bar icon; starts the server itself) | **⌃⌘S** |
| Windows | `powershell -ExecutionPolicy Bypass -File desktop\windows\install.ps1` (Start Menu shortcuts with icon) | **Ctrl+Alt+S** |
| Linux | `./desktop/linux/install.sh` (app launcher + GNOME shortcut; needs `wl-clipboard` or `xclip`) | **Ctrl+Alt+S** |

On macOS, ⌃⌘S works in two ways:

1. **With text selected:** the app copies the selection, after you give it *Accessibility* permission once (System Settings → Privacy & Security → Accessibility). Your clipboard is restored afterwards.
2. **With nothing selected** (or without that permission): a crosshair appears, like ⌘⇧4. Drag over code anywhere on screen, even in an image or video. The text is read with on-device OCR (Vision). macOS asks for *Screen Recording* permission the first time.

Inside the Code Reviewer window or browser tab, the same key explains the selected lines directly. Any open Code Reviewer tab jumps to the result automatically. The `code-reviewer snip` command does the same from a terminal or any hotkey tool.

### CLI / CI

```bash
node bin/code-reviewer.js check  [repo] --target HEAD         # static checks, exit 1 on Blocker
node bin/code-reviewer.js review [repo] --kind qa --target main..HEAD
node bin/code-reviewer.js why    [repo] --target HEAD
node bin/code-reviewer.js explain src/cart.js:14-16 [repo] --question "why 25%?"
```

`--target` is `WORKTREE` (default), a commit sha, or a `base..head` range.

## AI providers

Pick a provider in **Settings → AI agent**. With `auto`, the first available one is used:

| Provider | How it works | Setup |
|---|---|---|
| `claude-cli` | Runs Claude Code headless (`claude -p`) in the repo with read-only tools, so the agent can read more of the code itself | Install Claude Code; set *Claude CLI path* if it is not on `PATH` |
| `anthropic-api` | Claude API through the official SDK (`claude-opus-5-5`, adaptive thinking, server-side refusal fallback) | `npm install @anthropic-ai/sdk`, then `ant auth login` or set `ANTHROPIC_API_KEY` |
| `none` | No AI. You still get diffs, commit-message why-notes, the graph, static checks, comments, and history-based explanations | — |

Extensions can add more providers.

## Skills

Each AI task uses a skill (agent prompt). For each slot, the app searches these places in order:

1. A path set in Settings
2. `<repo>/.claude/agents/<name>.md` or `<repo>/.claude/skills/<name>/SKILL.md`
3. `~/.claude/agents/<name>.md` or `~/.claude/skills/<name>/SKILL.md`
4. The built-in generic one in `skills/`

| Slot | Agent name | Used for |
|---|---|---|
| reviewer | `code-reviewer` | AI review |
| qa | `qa-tester` | QA analysis (test plan + bugs) |
| why | `change-explainer` | Why-notes |
| explainer | `code-explainer` | "Explain why this code exists" |
| rewriter | `code-rewriter` | Proposals for actionable comments |

Your existing `~/.claude/agents/code-reviewer.md` and `qa-tester.md` are picked up automatically.

## Auto-check vs manual

- **Manual:** toolbar buttons on any target (Explain why, Static checks, AI review, QA analysis, plus review kinds from extensions).
- **Auto-check:** the toggle in the top bar. The app polls git, so it works on any OS and file system. In Settings you choose what runs on each new commit (why-notes, static checks, AI review, QA) and what runs on working-tree edits (debounced). Results appear in *Reviews*, as badges on the change, and inline in the diff.

## Comments that drive changes

Click a line number in a diff or file to comment; shift-click to select a range. Pick a type. Types marked as actions (*Bug, Change request, Rewrite logic, Refactor, Needs test, Explain/document*, or your own) get a **Send to agent** button. The rewriter agent returns line-range edits, and the app shows them as a diff. **Apply** writes them to the working tree, after checking that the file has not changed since the proposal was made. Comments have replies and an open / in-progress / proposed / applied / resolved status.

## Extensions

An extension is a JS module:

```js
export default {
  id: 'my-ext', name: 'My extension', description: '…',
  activate(api) {
    api.registerLanguage({ id, extensions: ['.foo'], blockStyle: 'braces' | 'indent',
      parse: (src, file) => ({ imports: [{ spec, line }], symbols: [{ name, kind, line }], moduleKeys: [] }),
      resolve: (spec, fromFile, { fileSet, keyMap }) => ['path/of/target'] /* optional */ });
    api.registerChecker({ id, name, description, run: ({ files, root, target, settings, readFile }) => [/* findings */] });
    api.registerCommentType({ id, label, color, icon, description, action: 'rewrite', instruction: '…' });
    api.registerReviewKind({ id, label, skill: 'reviewer', instructions: '…' });
    api.registerProvider({ id, name, available: (settings) => true, complete: async ({ system, prompt, cwd, settings }) => 'text' });
    api.registerExporter({ id, name, ext: 'md', mime: 'text/markdown', export: (data) => 'text' });
  },
};
```

Extensions are loaded from:

- `extensions/`: built-in (languages, static checks, comment types, exporters)
- `~/.code-reviewer/extensions/`: yours, for all projects
- `<repo>/.code-reviewer/extensions/`: per project. These run that repository's code, so they load only if **Settings → trust project extensions** is on.

See `examples/extensions/team-rules.js` for a checker, a comment type, a review kind and an exporter.

Built-in language support (regex-based, dependency-free) covers JS/TS, Python, Kotlin, Java/Groovy/Scala, Swift, Go, Dart, C#, Rust, PHP, Ruby and C/C++/Obj-C.

## Security notes

- The server listens on `127.0.0.1` only, checks the `Host` header, and requires a custom header on API calls. This blocks cross-site requests and DNS rebinding.
- The agent runs with read-only tools. Code is changed only when you press **Apply** on a proposal.
- Static checks flag secrets without echoing them.
