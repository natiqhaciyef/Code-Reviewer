import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { run, openInBrowser } from './util.js';

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'code-reviewer.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Read the text the user has selected right now, per platform. */
export async function readSelection({ clipboard = false } = {}) {
  const p = process.platform;
  if (p === 'win32') {
    // The hotkey's Ctrl+Alt are still down for a moment: wait, copy, read.
    const ps = 'Add-Type -AssemblyName System.Windows.Forms; Start-Sleep -Milliseconds 350; '
      + (clipboard ? '' : "[System.Windows.Forms.SendKeys]::SendWait('^c'); Start-Sleep -Milliseconds 250; ")
      + 'Get-Clipboard -Raw';
    return run('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], { allowFail: true }).then((r) => r.stdout);
  }
  if (p === 'darwin') return run('pbpaste', [], { allowFail: true }).then((r) => r.stdout); // the macOS app copies the selection itself
  // Linux: the PRIMARY selection is whatever is highlighted — no copy needed.
  const tries = clipboard
    ? [['wl-paste', ['--no-newline']], ['xclip', ['-o', '-selection', 'clipboard']], ['xsel', ['-b']]]
    : [['wl-paste', ['--primary', '--no-newline']], ['xclip', ['-o', '-selection', 'primary']], ['xsel', ['-p']]];
  for (const [cmd, args] of tries) {
    try { const out = await run(cmd, args, { timeout: 3000 }); if (out.trim()) return out; } catch { /* next tool */ }
  }
  throw new Error('No selection found. Install wl-clipboard (Wayland) or xclip/xsel (X11).');
}

async function health(base) {
  try { const r = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(1500) }); const j = await r.json(); return j.app === 'code-reviewer' ? j : null; } catch { return null; }
}

/** Start the server in the background if it is not running yet. */
export async function ensureServer(port) {
  const base = `http://localhost:${port}`;
  if (await health(base)) return base;
  spawn(process.execPath, [BIN, 'serve', '--no-open', '--port', String(port)], { detached: true, stdio: 'ignore', windowsHide: true, env: { ...process.env, CR_OPEN_CWD: '0' } }).unref();
  for (let i = 0; i < 60; i++) { await sleep(250); if (await health(base)) return base; }
  throw new Error('Could not start the Code Reviewer server.');
}

/** Hotkey entry point: selection → server → explanation shown in the UI. */
export async function snip({ port = 4870, clipboard = false, question } = {}) {
  const text = await readSelection({ clipboard });
  if (!text || !text.trim()) throw new Error('Nothing selected.');
  const base = await ensureServer(port);
  const res = await fetch(`${base}/api/snippet`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Code-Reviewer': '1' },
    body: JSON.stringify({ text, question, source: 'hotkey' }),
  });
  const out = await res.json();
  if (!res.ok) { openInBrowser(base); throw new Error(out.error); }
  const h = await health(base);
  // An open Code Reviewer tab jumps to the result by itself (live event); otherwise open one.
  if (!h?.clients) {
    const q = new URLSearchParams({ p: out.project, j: out.jobId, found: out.found ? '1' : '0', ...(out.found ? { f: out.file, s: String(out.start), e: String(out.end) } : {}) });
    openInBrowser(`${base}/#analyze?${q}`);
  }
  return out;
}
