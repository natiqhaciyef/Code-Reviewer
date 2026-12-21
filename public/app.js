/* Code Reviewer — web UI (vanilla JS, no build step). */
(function () {
  const { esc, render: md } = window.MD;
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const WT = 'WORKTREE';

  const S = {
    project: null, pid: null, view: 'changes', target: WT, commits: [], commitSkip: 0, changes: null,
    selection: null, explore: { file: null, rev: null, text: '', comments: [], sel: null }, graph: null, graphLevel: 'files',
    graphScope: 'changed', jobs: new Map(), reviewsSel: null, files: [],
  };

  // ─────────────────────────── helpers ───────────────────────────
  async function http(method, url, body) {
    const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json', 'X-Code-Reviewer': '1' }, body: body ? JSON.stringify(body) : undefined });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || res.statusText);
    return data;
  }
  const api = (method, path, body) => http(method, `/api/p/${S.pid}/${path}`, body);
  const qs = (o) => new URLSearchParams(Object.entries(o).filter(([, v]) => v != null && v !== '')).toString();

  function toast(msg, kind = '') {
    const t = document.createElement('div'); t.className = `toast ${kind}`; t.textContent = msg;
    $('#toasts').append(t); setTimeout(() => t.remove(), kind === 'err' ? 9000 : 4500);
  }
  const guard = (fn) => async (...a) => { try { return await fn(...a); } catch (e) { toast(e.message, 'err'); } };
  const ago = (iso) => { if (!iso) return ''; const s = (Date.now() - new Date(iso)) / 1000; if (s < 60) return 'just now'; if (s < 3600) return `${Math.floor(s / 60)}m ago`; if (s < 86400) return `${Math.floor(s / 3600)}h ago`; return new Date(iso).toLocaleDateString(); };
  const targetLabel = (t) => (t === WT ? 'Working changes' : t.includes('..') ? t : t.slice(0, 8));
  const typeDef = (id) => (S.project?.commentTypes || []).find((t) => t.id === id) || { id, label: id, color: '#64748b', icon: '•' };
  const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

  function popover(html, anchor) {
    const p = $('#popover'); p.innerHTML = html; p.classList.remove('hidden');
    const r = anchor.getBoundingClientRect();
    const top = Math.min(window.innerHeight - p.offsetHeight - 10, r.bottom + 6);
    p.style.top = `${Math.max(10, top)}px`; p.style.left = `${Math.min(window.innerWidth - p.offsetWidth - 10, r.left)}px`;
    return p;
  }
  const closePopover = () => $('#popover').classList.add('hidden');
  function modal(html) { $('#modalBox').innerHTML = html; $('#modal').classList.remove('hidden'); return $('#modalBox'); }
  const closeModal = () => $('#modal').classList.add('hidden');
  $('#modal').addEventListener('click', (e) => { if (e.target.id === 'modal') closeModal(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { closePopover(); closeModal(); $('#jobsPanel').classList.add('hidden'); } });
  document.addEventListener('mousedown', (e) => { if (!$('#popover').contains(e.target) && !e.target.closest('[data-keep-popover]')) closePopover(); });

  // ─────────────────────────── project ───────────────────────────
  async function loadProjects(selectId) {
    const data = await http('GET', '/api/projects');
    const sel = $('#projectSelect');
    sel.innerHTML = data.open.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('') || '<option value="">No project</option>';
    if (selectId) sel.value = selectId;
    S.recent = data.recent;
    if (!data.open.length) return openProjectDialog();
    await selectProject(sel.value);
  }

  async function selectProject(id) {
    if (!id) return;
    S.pid = id; S.target = WT; S.commitSkip = 0; S.explore = { file: null, rev: null, text: '', comments: [], sel: null }; S.graph = null;
    S.project = await api('GET', 'info');
    renderHeader();
    await Promise.all([loadCommits(), loadChanges()]);
    refreshCommentCount();
    if (S.view !== 'changes') showView(S.view);
  }

  function openProjectDialog() {
    const box = modal(`<h3>Open a repository</h3><p class="muted">Any git project on this machine. Review notes are stored in <span class="kbd">&lt;repo&gt;/.code-reviewer/</span>.</p>
      <input id="openPath" style="width:100%" placeholder="/path/to/repo">
      <div class="list" style="margin-top:8px">${(S.recent || []).map((r) => `<div class="item" data-path="${esc(r)}"><div class="title mono">${esc(r)}</div></div>`).join('')}</div>
      <div class="toolbar"><button id="openGo">Open</button><button class="ghost" id="openCancel">Cancel</button></div>`);
    const go = guard(async (p) => { const info = await http('POST', '/api/projects/open', { path: p }); closeModal(); await loadProjects(info.id); });
    $('#openGo', box).onclick = () => go($('#openPath', box).value.trim());
    $('#openPath', box).onkeydown = (e) => { if (e.key === 'Enter') go(e.target.value.trim()); };
    $('#openCancel', box).onclick = closeModal;
    $$('.item', box).forEach((i) => { i.onclick = () => go(i.dataset.path); });
    $('#openPath', box).focus();
  }

  function renderHeader() {
    const p = S.project;
    $('#branchBadge').textContent = `⎇ ${p.branch}`;
    const ai = p.agent.active;
    $('#aiBadge').textContent = ai ? `AI: ${ai}` : 'AI: off (history only)';
    $('#aiBadge').className = `badge ${ai ? 'ok' : 'off'}`;
    $('#autoCheckToggle').checked = !!p.settings.autoCheck.enabled;
    $('#cfType').innerHTML = `<option value="">All types</option>${p.commentTypes.map((t) => `<option value="${esc(t.id)}">${esc(t.label)}</option>`).join('')}`;
  }

  $('#projectSelect').onchange = guard((e) => selectProject(e.target.value));
  $('#openProjectBtn').onclick = openProjectDialog;
  $('#autoCheckToggle').onchange = guard(async (e) => {
    S.project = await api('POST', 'settings', { patch: { autoCheck: { enabled: e.target.checked } } });
    toast(e.target.checked ? 'Auto-check on: new commits and edits are checked automatically.' : 'Auto-check off: run checks manually.');
  });

  // ─────────────────────────── views ───────────────────────────
  function showView(v) {
    S.view = v;
    $$('#tabs button').forEach((b) => b.classList.toggle('active', b.dataset.view === v));
    $$('.view').forEach((s) => s.classList.toggle('active', s.id === `view-${v}`));
    if (!S.pid) return;
    if (v === 'graph') loadGraph();
    if (v === 'explore') loadExplore();
    if (v === 'reviews') loadReviews();
    if (v === 'comments') loadComments();
    if (v === 'settings') renderSettings();
  }
  $$('#tabs button').forEach((b) => { b.onclick = () => showView(b.dataset.view); });

  // ─────────────────────────── changes: targets ───────────────────────────
  async function loadCommits(more) {
    if (!more) { S.commits = []; S.commitSkip = 0; }
    const list = await api('GET', `commits?${qs({ limit: 60, skip: S.commitSkip })}`);
    S.commits.push(...list); S.commitSkip += list.length;
    $('#moreCommitsBtn').classList.toggle('hidden', list.length < 60);
    renderTargets();
  }
  $('#moreCommitsBtn').onclick = guard(() => loadCommits(true));

  function renderTargets() {
    const items = [`<div class="item ${S.target === WT ? 'active' : ''}" data-target="${WT}"><div class="title"><b>Working changes</b></div><div class="meta">uncommitted + untracked</div></div>`];
    if (S.target.includes('..')) items.push(`<div class="item active" data-target="${esc(S.target)}"><div class="title mono">${esc(S.target)}</div><div class="meta">range</div></div>`);
    for (const c of S.commits) {
      items.push(`<div class="item ${S.target === c.sha ? 'active' : ''}" data-target="${esc(c.sha)}"><div class="title">${esc(c.subject)}</div><div class="meta"><span class="mono">${esc(c.short)}</span><span>${esc(c.author)}</span><span>${ago(c.date)}</span></div></div>`);
    }
    $('#targetList').innerHTML = items.join('');
    $$('#targetList .item').forEach((i) => { i.onclick = guard(() => setTarget(i.dataset.target)); });
  }

  async function setTarget(t) { S.target = t; renderTargets(); await loadChanges(); S.graph = null; }
  $('#compareBtn').onclick = guard(() => { const v = $('#compareInput').value.trim(); if (!v.includes('..')) throw new Error('Use base..head, e.g. main..HEAD'); return setTarget(v); });

  // ─────────────────────────── changes: content ───────────────────────────
  async function loadChanges() {
    S.changes = await api('GET', `changes?${qs({ target: S.target })}`);
    renderFiles(); renderChanges();
  }
  const reloadChanges = debounce(guard(loadChanges), 300);

  function latestFindings() {
    // newest run of each kind for this target
    const seen = new Set(); const out = [];
    for (const r of S.changes.reviews) { if (seen.has(r.kind)) continue; seen.add(r.kind); for (const f of r.findings || []) out.push({ ...f, kind: r.kind }); }
    return out;
  }

  function renderFiles() {
    const ch = S.changes; const findings = latestFindings();
    $('#fileCount').textContent = `(${ch.files.length})`;
    $('#fileList').innerHTML = ch.files.map((f) => {
      const nc = ch.comments.filter((c) => c.file === f.path && !['resolved', 'applied'].includes(c.status)).length;
      const nf = findings.filter((x) => x.file === f.path).length;
      return `<div class="item" data-file="${esc(f.path)}"><div class="title mono" title="${esc(f.path)}">${esc(f.path.split('/').pop())}</div>
        <div class="meta"><span class="status ${f.status}">${f.status}</span><span class="plus">+${f.additions}</span><span class="minus">-${f.deletions}</span>${nc ? `<span>💬 ${nc}</span>` : ''}${nf ? `<span>⚠ ${nf}</span>` : ''}<span class="muted" title="${esc(f.path)}">${esc(f.path.split('/').slice(0, -1).join('/'))}</span></div></div>`;
    }).join('') || '<div class="muted">No changes.</div>';
    $$('#fileList .item').forEach((i) => { i.onclick = () => document.getElementById(`file-${cssId(i.dataset.file)}`)?.scrollIntoView({ behavior: 'smooth' }); });
  }
  const cssId = (s) => s.replace(/[^\w-]/g, '_');

  function noteHtml(note, { label = 'Why', file = null, hunkId = null, placeholder } = {}) {
    if (!note) return `<div class="why empty" data-file="${esc(file || '')}" data-hunk="${esc(hunkId || '')}"><button class="link add-why">+ ${placeholder || 'Add why'}</button></div>`;
    const src = { 'commit-message': 'from commit message', ai: 'AI', user: `by ${note.author || 'you'}` }[note.source] || note.source;
    return `<div class="why" data-file="${esc(file || '')}" data-hunk="${esc(hunkId || '')}"><div class="why-actions"><button class="link edit-why">edit</button></div><span class="why-label">${esc(label)}</span><span class="src">${esc(src)}</span>\n${esc(note.why)}</div>`;
  }

  function findingHtml(f) {
    return `<div class="finding sev-${esc(f.severity || 'Minor')}"><div class="ftitle">${esc(f.title || f.problem || 'Finding')}</div>
      <div class="fmeta">${esc(f.severity || '')} · ${esc(f.type || '')} · ${esc(f.kind || f.checker || '')}${f.file ? ` · ${esc(f.file)}${f.line ? `:${f.line}` : ''}` : ''}</div>
      <dl>${f.expected ? `<dt>Expected</dt><dd>${esc(f.expected)}</dd>` : ''}${f.problem && f.title ? `<dt>Problem</dt><dd>${esc(f.problem)}</dd>` : ''}${f.scenario ? `<dt>Scenario</dt><dd>${esc(f.scenario)}</dd>` : ''}${f.fix ? `<dt>Fix</dt><dd>${esc(f.fix)}</dd>` : ''}</dl></div>`;
  }

  function commentHtml(c, { full = false } = {}) {
    const t = typeDef(c.type);
    const actionable = t.action === 'rewrite';
    const prop = c.proposal;
    return `<div class="comment" data-cid="${esc(c.id)}" style="--c:${esc(t.color)}">
      <div class="chead"><span class="type">${esc(t.icon || '')} ${esc(t.label)}</span><span class="pill ${esc(c.status)}">${esc(c.status)}</span><span>${esc(c.author || '')}</span><span>${ago(c.createdAt)}</span>
        ${full ? `<span class="mono">${esc(c.file)}:${c.line}${c.endLine > c.line ? `-${c.endLine}` : ''}</span><span>${esc(targetLabel(c.target))}</span>` : ''}</div>
      ${full && c.code ? `<pre class="snip">${esc(c.code)}</pre>` : ''}
      <div class="body">${esc(c.body)}</div>
      ${c.replies?.length ? `<div class="replies">${c.replies.map((r) => `<div><b>${esc(r.author || '')}</b> <span class="muted">${ago(r.at)}</span><div class="body">${esc(r.body)}</div></div>`).join('')}</div>` : ''}
      ${c.proposalError && c.status === 'open' ? `<div class="finding sev-Major"><b>Agent could not propose a change:</b> ${esc(c.proposalError.slice(0, 600))}</div>` : ''}
      ${prop ? `<div class="card" style="margin:6px 0"><b>Proposed change</b> <span class="muted">(${esc(prop.provider || '')})</span><div class="md">${md(prop.summary || '')}</div>
          ${prop.files.map((f) => f.diff ? `<div class="mono muted">${esc(f.file)}</div>${diffTable(f.diff, { readonly: true })}` : '').join('')}
          ${c.status === 'proposed' ? `<div class="actions"><button class="small act-apply">Apply to working tree</button><button class="small ghost act-discard">Discard</button><button class="small ghost act-propose">Ask again</button></div>` : ''}</div>` : ''}
      <div class="actions">
        ${actionable && !['in-progress', 'proposed', 'applied'].includes(c.status) ? `<button class="small act-propose">▶ Send to agent</button>` : ''}
        ${c.status === 'in-progress' ? '<span class="muted"><span class="spinner"></span> agent is working…</span>' : ''}
        <button class="small ghost act-reply">Reply</button>
        ${['resolved', 'applied'].includes(c.status) ? '<button class="small ghost act-reopen">Reopen</button>' : '<button class="small ghost act-resolve">Resolve</button>'}
        ${full ? '<button class="small ghost act-goto">Open</button>' : ''}
        <button class="small danger act-delete">Delete</button>
      </div></div>`;
  }

  function diffTable(f, { readonly = false, comments = [], findings = [], selectable = false } = {}) {
    const rows = [];
    for (const h of f.hunks) {
      rows.push(`<tr><td colspan="4" class="hunk-head">${esc(h.header)}</td></tr>`);
      for (const l of h.lines) {
        const cls = l.type === 'add' ? 'add' : l.type === 'del' ? 'del' : '';
        const side = l.type === 'del' ? 'old' : 'new'; const no = side === 'old' ? l.oldNo : l.newNo;
        rows.push(`<tr class="${cls}" data-side="${side}" data-no="${no}"><td class="ln">${l.oldNo ?? ''}</td><td class="ln">${l.newNo ?? ''}</td><td class="sg">${l.type === 'add' ? '+' : l.type === 'del' ? '-' : ''}</td><td class="code">${esc(l.text)}</td></tr>`);
        if (!readonly) {
          const here = comments.filter((c) => (c.side || 'new') === side && c.endLine === no && !c._placed);
          here.forEach((c) => { c._placed = true; });
          const fh = side === 'new' ? findings.filter((x) => x.line === no && !x._placed) : [];
          fh.forEach((x) => { x._placed = true; });
          if (here.length || fh.length) rows.push(`<tr class="anno"><td colspan="4">${fh.map(findingHtml).join('')}${here.map((c) => commentHtml(c)).join('')}</td></tr>`);
        }
      }
    }
    return `<table class="diff${selectable ? ' selectable' : ''}" data-file="${esc(f.path)}"><colgroup><col style="width:48px"><col style="width:48px"><col style="width:16px"><col></colgroup>${rows.join('')}</table>`;
  }

  function renderChanges() {
    const ch = S.changes; const el = $('#changesContent');
    const notes = ch.notes; const findings = latestFindings();
    const note = (file, hunk) => notes.find((n) => n.file === file && n.hunkId === hunk);
    const head = ch.target === WT ? '<h2>Working changes</h2><div class="muted">Uncommitted edits and untracked files compared with HEAD.</div>'
      : ch.commits.length === 1 ? `<h2>${esc(ch.commits[0].subject)}</h2><div class="muted"><span class="mono">${esc(ch.commits[0].short)}</span> · ${esc(ch.commits[0].author)} · ${new Date(ch.commits[0].date).toLocaleString()}</div>${ch.commits[0].body ? `<div class="md">${md(ch.commits[0].body)}</div>` : ''}`
        : `<h2 class="mono">${esc(ch.target)}</h2><div class="muted">${ch.commits.length} commits</div>`;
    const kinds = S.project.reviewKinds || [];
    const verdicts = ch.reviews.slice(0, 6).map((r) => `<span class="pill" title="${esc(r.createdAt)}">${esc(r.kind)}: ${r.verdict ? esc(r.verdict) : `${(r.findings || []).length} finding(s)`} · ${r.trigger === 'auto' ? 'auto' : 'manual'} · ${ago(r.createdAt)}</span>`).join('');
    const loose = findings.filter((f) => !f.file || !ch.files.some((x) => x.path === f.file));
    const totalAdd = ch.files.reduce((s, f) => s + f.additions, 0); const totalDel = ch.files.reduce((s, f) => s + f.deletions, 0);

    let html = `<div class="target-head">${head}
      <div class="muted" style="margin-top:4px">${ch.files.length} file(s) · <span class="plus">+${totalAdd}</span> <span class="minus">-${totalDel}</span></div>
      ${noteHtml(note(null, null), { label: 'Why (commit)', placeholder: 'Add why for the whole change' })}
      ${note(null, 'summary') ? noteHtml(note(null, 'summary'), { label: 'Why (summary)', hunkId: 'summary' }) : ''}
      <div class="toolbar">
        <button data-act="why" title="Write why-notes for every file and hunk">✦ Explain why (AI)</button>
        <button data-act="static" class="ghost" title="Offline checks from extensions">Static checks</button>
        <button data-act="review" class="ghost" title="Your code-reviewer skill">AI review</button>
        <button data-act="qa" class="ghost" title="Your qa-tester skill">QA analysis</button>
        ${kinds.map((k) => `<button data-act="review:${esc(k.id)}" class="ghost">${esc(k.label)}</button>`).join('')}
        <span class="spacer"></span>
        <select id="exportSel"><option value="">Export…</option>${(S.project.exporters || []).map((x) => `<option value="${esc(x.id)}">${esc(x.name)}</option>`).join('')}</select>
      </div>
      ${verdicts ? `<div class="verdicts">${verdicts}</div>` : ''}
      ${loose.length ? `<div style="margin-top:8px">${loose.map(findingHtml).join('')}</div>` : ''}
    </div>`;
    if (!ch.files.length) html += '<div class="empty-state">No changes for this target.</div>';
    for (const f of ch.files) {
      const fc = ch.comments.filter((c) => c.file === f.path).map((c) => ({ ...c }));
      const ff = findings.filter((x) => x.file === f.path).map((x) => ({ ...x }));
      html += `<div class="file-card" id="file-${cssId(f.path)}"><div class="file-head"><span class="status ${f.status}">${f.status}</span><span class="path" title="${esc(f.path)}">${esc(f.oldPath && f.oldPath !== f.path ? `${f.oldPath} → ` : '')}${esc(f.path)}</span><span class="plus">+${f.additions}</span><span class="minus">-${f.deletions}</span><span class="spacer"></span>
        <button class="small ghost" data-open="${esc(f.path)}" title="Open the full file in Explore">Open file</button><button class="small ghost" data-graph="${esc(f.path)}" title="Show in the logic graph">Graph</button></div>
        <div class="file-body">${noteHtml(note(f.path, null), { label: 'Why this file', file: f.path, placeholder: 'Add why this file changed' })}`;
      if (f.binary) html += '<div class="muted">Binary file</div>';
      for (const h of f.hunks) {
        html += `<div class="hunk">${noteHtml(note(f.path, h.id), { label: 'Why', file: f.path, hunkId: h.id, placeholder: 'Add why for this hunk' })}${diffTable({ ...f, hunks: [h] }, { comments: fc, findings: ff, selectable: true })}</div>`;
      }
      const unplacedC = fc.filter((c) => !c._placed); const unplacedF = ff.filter((x) => !x._placed);
      if (unplacedC.length || unplacedF.length) html += `<div style="margin-top:8px"><div class="side-title">Outside the shown hunks</div>${unplacedF.map(findingHtml).join('')}${unplacedC.map((c) => commentHtml(c)).join('')}</div>`;
      html += '</div></div>';
    }
    el.innerHTML = html;
    bindChangesEvents(el);
  }

  function bindChangesEvents(el) {
    $$('[data-act]', el).forEach((b) => {
      b.onclick = guard(async () => {
        const a = b.dataset.act;
        if (a === 'why') await api('POST', 'why', { target: S.target });
        else if (a === 'static') await api('POST', 'static', { target: S.target });
        else if (a === 'review' || a === 'qa') await api('POST', 'review', { target: S.target, kind: a });
        else if (a.startsWith('review:')) await api('POST', 'review', { target: S.target, kind: a.slice(7) });
        toast('Started — see Jobs.');
      });
    });
    const exp = $('#exportSel', el);
    if (exp) exp.onchange = () => { if (exp.value) { downloadExport(exp.value); exp.value = ''; } };
    $$('[data-open]', el).forEach((b) => { b.onclick = () => openInExplore(b.dataset.open, null); });
    $$('[data-graph]', el).forEach((b) => { b.onclick = () => { S.graphFocus = b.dataset.graph; showView('graph'); }; });
    $$('.why', el).forEach((w) => {
      const btn = $('.add-why, .edit-why', w); if (!btn) return;
      btn.onclick = () => editNote(w);
    });
    bindLineSelection(el, (sel, anchorEl) => openComposer({ ...sel, target: S.target }, anchorEl));
    bindCommentActions(el);
  }

  async function downloadExport(id) {
    const res = await fetch(`/api/p/${S.pid}/export?${qs({ exporter: id, target: S.target })}`, { headers: { 'X-Code-Reviewer': '1' } });
    if (!res.ok) return toast((await res.json()).error, 'err');
    const blob = await res.blob(); const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = (res.headers.get('Content-Disposition') || '').match(/filename="([^"]+)"/)?.[1] || 'review'; a.click();
  }

  function editNote(w) {
    const file = w.dataset.file || null; const hunk = w.dataset.hunk || null;
    const cur = S.changes.notes.find((n) => n.file === file && n.hunkId === hunk);
    w.className = 'why'; w.innerHTML = `<textarea placeholder="Why was this changed? (stored as a review note, not as a code comment)">${esc(cur?.why || '')}</textarea><div class="toolbar"><button class="small">Save</button><button class="small ghost">Cancel</button></div>`;
    const [save, cancel] = $$('button', w);
    $('textarea', w).focus();
    save.onclick = guard(async () => { await api('POST', 'notes', { target: S.target, file, hunkId: hunk, why: $('textarea', w).value.trim() }); await loadChanges(); });
    cancel.onclick = () => renderChanges();
  }

  // Line selection on any diff/code table: click line number, shift-click to extend.
  function bindLineSelection(root, onPick) {
    let anchor = null;
    $$('table.selectable td.ln', root).forEach((td) => {
      td.setAttribute('data-keep-popover', '');
      td.onclick = (ev) => {
        const tr = td.parentElement; const table = tr.closest('table');
        const side = tr.dataset.side; const no = +tr.dataset.no;
        if (!no) return;
        if (ev.shiftKey && anchor && anchor.table === table && anchor.side === side) {
          const a = Math.min(anchor.no, no); const b = Math.max(anchor.no, no);
          $$('tr', table).forEach((r) => r.classList.toggle('sel', r.dataset.side === side && +r.dataset.no >= a && +r.dataset.no <= b));
          const code = $$('tr', table).filter((r) => r.dataset.side === side && +r.dataset.no >= a && +r.dataset.no <= b).map((r) => r.lastElementChild.textContent).join('\n');
          onPick({ file: table.dataset.file, line: a, endLine: b, side, code }, td);
        } else {
          $$('tr.sel', root).forEach((r) => r.classList.remove('sel'));
          tr.classList.add('sel'); anchor = { table, side, no };
          onPick({ file: table.dataset.file, line: no, endLine: no, side, code: tr.lastElementChild.textContent }, td);
        }
      };
    });
  }

  function openComposer(sel, anchorEl, extraButtons = '') {
    const types = S.project.commentTypes;
    const p = popover(`<div class="composer"><div class="muted mono">${esc(sel.file)}:${sel.line}${sel.endLine > sel.line ? `-${sel.endLine}` : ''} <span class="muted">(shift-click another line number for a range)</span></div>
      <div class="row"><select id="cType">${types.map((t) => `<option value="${esc(t.id)}">${esc(t.icon || '')} ${esc(t.label)}</option>`).join('')}</select><span id="cTypeDesc" class="muted"></span></div>
      <textarea id="cBody" placeholder="Your comment. For actionable types, describe what the agent should change."></textarea>
      <div class="row"><button id="cSave">Comment</button><button id="cSaveRun" class="ghost">Comment &amp; send to agent</button>${extraButtons}<button id="cCancel" class="ghost">Cancel</button></div></div>`, anchorEl);
    const upd = () => { const t = typeDef($('#cType', p).value); $('#cTypeDesc', p).textContent = t.description || ''; $('#cSaveRun', p).classList.toggle('hidden', t.action !== 'rewrite'); };
    $('#cType', p).onchange = upd; upd();
    $('#cBody', p).focus();
    const save = guard(async (runAgent) => {
      const body = $('#cBody', p).value.trim(); if (!body) return toast('Write a comment first.', 'err');
      const c = await api('POST', 'comments', { ...sel, type: $('#cType', p).value, body });
      closePopover();
      if (runAgent) { await api('POST', `comments/${c.id}/propose`); toast('Sent to the agent — the proposal will appear on the comment.'); }
      refreshAfterComments();
    });
    $('#cSave', p).onclick = () => save(false);
    $('#cSaveRun', p).onclick = () => save(true);
    $('#cCancel', p).onclick = closePopover;
    return p;
  }

  function bindCommentActions(root) {
    $$('.comment', root).forEach((el) => {
      const id = el.dataset.cid;
      const on = (sel, fn) => { const b = $(sel, el); if (b) b.onclick = guard(fn); };
      on(':scope > .actions .act-propose, .card .act-propose', async () => { await api('POST', `comments/${id}/propose`); toast('Sent to the agent.'); refreshAfterComments(); });
      on('.act-apply', async () => { await api('POST', `comments/${id}/apply`); toast('Applied to the working tree.', 'ok'); refreshAfterComments(); });
      on('.act-discard', async () => { await api('POST', `comments/${id}/discard`); refreshAfterComments(); });
      on('.act-resolve', async () => { await api('PATCH', `comments/${id}`, { status: 'resolved' }); refreshAfterComments(); });
      on('.act-reopen', async () => { await api('PATCH', `comments/${id}`, { status: 'open' }); refreshAfterComments(); });
      on('.act-delete', async () => { if (!confirm('Delete this comment?')) return; await api('DELETE', `comments/${id}`); refreshAfterComments(); });
      on('.act-goto', async () => {
        const c = (S.allComments || []).find((x) => x.id === id); if (!c) return;
        if (c.target === 'FILE') openInExplore(c.file, c.line); else { showView('changes'); await setTarget(c.target); setTimeout(() => document.getElementById(`file-${cssId(c.file)}`)?.scrollIntoView(), 50); }
      });
      on('.act-reply', async () => {
        const p = popover('<div class="composer"><textarea id="rBody" placeholder="Reply…"></textarea><div class="row"><button id="rSave">Reply</button></div></div>', $('.act-reply', el));
        $('#rBody', p).focus();
        $('#rSave', p).onclick = guard(async () => { await api('POST', `comments/${id}/reply`, { body: $('#rBody', p).value }); closePopover(); refreshAfterComments(); });
      });
    });
  }

  function refreshAfterComments() {
    refreshCommentCount();
    if (S.view === 'changes') reloadChanges();
    if (S.view === 'comments') loadComments();
    if (S.view === 'explore' && S.explore.file) reloadExploreFile();
  }

  async function refreshCommentCount() {
    if (!S.pid) return;
    S.allComments = await api('GET', 'comments');
    const n = S.allComments.filter((c) => !['resolved', 'applied'].includes(c.status)).length;
    $('#openCommentsCount').textContent = n || '';
  }

  // ─────────────────────────── graph ───────────────────────────
  let graphView = null;
  $$('#graphLevel button').forEach((b) => { b.onclick = () => { S.graphLevel = b.dataset.level; $$('#graphLevel button').forEach((x) => x.classList.toggle('active', x === b)); renderGraph(); }; });
  $$('#graphScope button').forEach((b) => { b.onclick = () => { S.graphScope = b.dataset.scope; $$('#graphScope button').forEach((x) => x.classList.toggle('active', x === b)); renderGraph(); }; });
  $('#moduleDepth').onchange = () => renderGraph();
  $('#graphSearch').oninput = debounce(() => {
    const q = $('#graphSearch').value.trim().toLowerCase(); if (!q || !graphView) return;
    const n = graphView.nodes.find((x) => x.label.toLowerCase().includes(q)) || graphView.nodes.find((x) => x.id.toLowerCase().includes(q));
    if (n) { graphView.focus(n.id); showGraphPanel(n); }
  }, 250);

  async function loadGraph() {
    if (!S.graph || S.graph.target !== S.target) {
      $('#graphInfo').innerHTML = '<span class="spinner"></span> building graph…';
      const g = await api('GET', `graph?${qs({ target: S.target })}`).catch((e) => { toast(e.message, 'err'); return null; });
      if (!g) return;
      S.graph = { ...g, target: S.target };
    }
    renderGraph();
  }

  function renderGraph() {
    const g = S.graph; if (!g) return;
    if (!graphView) graphView = new GraphView($('#graphSvg'), { onSelect: showGraphPanel, onOpen: (n) => n.file && openInExplore(n.file, n.line || null) });
    const changedFiles = new Set(g.nodes.filter((n) => n.changed).map((n) => n.id));
    let scope = S.graphScope;
    if (scope === 'changed' && !changedFiles.size) scope = 'all';
    let nodes = []; let edges = [];
    const neigh = (ids, list) => { const s = new Set(ids); for (const e of list) { if (ids.has(e.from)) s.add(e.to); if (ids.has(e.to)) s.add(e.from); } return s; };

    if (S.graphLevel === 'files' || S.graphLevel === 'modules') {
      let keep = new Set(g.nodes.map((n) => n.id));
      if (scope === 'changed') keep = neigh(changedFiles, g.edges);
      if (S.graphFocus) keep = new Set([...keep, ...neigh(new Set([S.graphFocus]), g.edges)]);
      const fileNodes = g.nodes.filter((n) => keep.has(n.id));
      if (S.graphLevel === 'files') {
        nodes = fileNodes.map((n) => ({ id: n.id, file: n.id, label: n.id.split('/').pop(), group: n.dir, changed: n.changed, r: 4 + Math.min(14, Math.sqrt(n.loc || 1) / 2), tooltip: `${n.id}\n${n.loc} lines · ${n.symbols.length} symbols${n.changed ? `\n${n.changed}` : ''}`, raw: n }));
        edges = g.edges.filter((e) => keep.has(e.from) && keep.has(e.to)).map((e) => ({ ...e, hot: changedFiles.has(e.from) || changedFiles.has(e.to) }));
      } else {
        const depth = +$('#moduleDepth').value || 2;
        const mod = (f) => f.split('/').slice(0, -1).slice(0, depth).join('/') || '(root)';
        const mods = new Map();
        for (const n of fileNodes) {
          const m = mod(n.id); if (!mods.has(m)) mods.set(m, { id: m, files: [], changed: 0, loc: 0 });
          const x = mods.get(m); x.files.push(n); x.loc += n.loc || 0; if (n.changed) x.changed++;
        }
        nodes = [...mods.values()].map((m) => ({ id: m.id, label: `${m.id} (${m.files.length})`, group: m.id.split('/')[0], changed: m.changed ? 'modified' : null, r: 6 + Math.min(26, Math.sqrt(m.files.length) * 3), tooltip: `${m.id}\n${m.files.length} files, ${m.loc} lines${m.changed ? `\n${m.changed} changed file(s)` : ''}`, raw: m, module: true }));
        const w = new Map();
        for (const e of g.edges) { if (!keep.has(e.from) || !keep.has(e.to)) continue; const a = mod(e.from); const b = mod(e.to); if (a === b) continue; const k = `${a}>${b}`; w.set(k, (w.get(k) || 0) + 1); }
        edges = [...w].map(([k, weight]) => { const [from, to] = k.split('>'); return { from, to, weight, hot: mods.get(from)?.changed || mods.get(to)?.changed }; });
      }
    } else {
      const sym = new Map(); for (const n of g.nodes) for (const s of n.symbols) sym.set(s.id, { ...s, file: n.id, dir: n.dir });
      let seeds;
      if (S.graphFocus) seeds = new Set(g.nodes.find((n) => n.id === S.graphFocus)?.symbols.map((s) => s.id) || []);
      else if (scope === 'changed') seeds = new Set([...sym.values()].filter((s) => s.changed).map((s) => s.id));
      else seeds = new Set([...sym.keys()].slice(0, 600));
      const keep = scope === 'all' && !S.graphFocus ? seeds : neigh(seeds, g.symbolEdges);
      nodes = [...keep].filter((id) => sym.has(id)).slice(0, 900).map((id) => { const s = sym.get(id); return { id, file: s.file, line: s.line, label: s.name, group: s.file, changed: s.changed ? 'modified' : null, r: s.kind === 'class' ? 9 : 5, tooltip: `${s.kind} ${s.name}\n${s.file}:${s.line}-${s.end}${s.changed ? '\nchanged' : ''}`, raw: s }; });
      const ids = new Set(nodes.map((n) => n.id));
      edges = g.symbolEdges.filter((e) => ids.has(e.from) && ids.has(e.to)).map((e) => ({ ...e, hot: sym.get(e.from)?.changed || sym.get(e.to)?.changed }));
    }
    const changedCount = nodes.filter((n) => n.changed).length;
    $('#graphInfo').textContent = `${nodes.length} nodes · ${edges.length} edges · ${changedCount} changed · changes of: ${targetLabel(S.target)}${S.graphFocus ? ` · focus: ${S.graphFocus}` : ''}${g.truncated ? ` · limited to ${g.nodes.length}/${g.totalFiles} files` : ''}`;
    if (!nodes.length) { graphView.setData([], []); $('#graphPanel').classList.add('hidden'); return; }
    graphView.setData(nodes, edges);
    if (S.graphFocus) setTimeout(() => { if (graphView.focus(S.graphFocus)) showGraphPanel(graphView.byId.get(S.graphFocus)); }, 1200);
  }

  function showGraphPanel(n) {
    const panel = $('#graphPanel');
    if (!n) { panel.classList.add('hidden'); return; }
    panel.classList.remove('hidden');
    const g = S.graph;
    if (n.module) {
      panel.innerHTML = `<h3 class="mono">${esc(n.id)}</h3><div class="muted">${n.raw.files.length} files${n.raw.changed ? `, ${n.raw.changed} changed` : ''}</div>
        <div class="list" style="margin-top:8px">${n.raw.files.map((f) => `<div class="item" data-f="${esc(f.id)}"><div class="title mono">${f.changed ? `<span class="status ${f.changed}">${f.changed}</span> ` : ''}${esc(f.id.split('/').pop())}</div></div>`).join('')}</div>`;
    } else if (n.raw && n.raw.symbols) {
      const f = n.raw;
      const imp = g.edges.filter((e) => e.from === f.id).map((e) => e.to); const by = g.edges.filter((e) => e.to === f.id).map((e) => e.from);
      const why = S.changes?.notes.find((x) => x.file === f.id && !x.hunkId);
      panel.innerHTML = `<h3 class="mono" style="word-break:break-all">${esc(f.id)}</h3><div class="muted">${f.loc} lines · ${esc(f.lang || '')} ${f.changed ? `· <span class="status ${f.changed}">${f.changed}</span>` : ''}</div>
        ${why ? `<div class="why"><span class="why-label">Why</span>${esc(why.why)}</div>` : ''}
        <div class="toolbar"><button class="small" id="gpOpen">Open &amp; explain</button><button class="small ghost" id="gpSyms">Functions graph</button>${f.changed ? '<button class="small ghost" id="gpDiff">Show diff</button>' : ''}</div>
        <div class="side-title">Functions &amp; classes</div>
        <div class="list sym-list">${f.symbols.map((s) => `<div class="item ${s.changed ? 'changed' : ''}" data-line="${s.line}"><span class="muted">${esc(s.kind)}</span> ${esc(s.name)} <span class="muted">:${s.line}</span>${s.changed ? ' ●' : ''}</div>`).join('') || '<span class="muted">none detected</span>'}</div>
        <div class="side-title">Imports (${imp.length})</div><div class="list">${imp.map((x) => `<div class="item" data-f="${esc(x)}"><div class="title mono">${esc(x)}</div></div>`).join('')}</div>
        <div class="side-title">Imported by (${by.length})</div><div class="list">${by.map((x) => `<div class="item" data-f="${esc(x)}"><div class="title mono">${esc(x)}</div></div>`).join('')}</div>`;
      $('#gpOpen', panel).onclick = () => openInExplore(f.id, null);
      $('#gpSyms', panel).onclick = () => { S.graphFocus = f.id; S.graphLevel = 'symbols'; $$('#graphLevel button').forEach((x) => x.classList.toggle('active', x.dataset.level === 'symbols')); renderGraph(); };
      const d = $('#gpDiff', panel); if (d) d.onclick = () => { showView('changes'); setTimeout(() => document.getElementById(`file-${cssId(f.id)}`)?.scrollIntoView(), 50); };
      $$('.sym-list .item', panel).forEach((i) => { i.onclick = () => openInExplore(f.id, +i.dataset.line); });
    } else {
      const s = n.raw;
      const callers = g.symbolEdges.filter((e) => e.to === n.id).map((e) => e.from); const calls = g.symbolEdges.filter((e) => e.from === n.id).map((e) => e.to);
      const lab = (id) => id.replace(/@\d+$/, '');
      panel.innerHTML = `<h3>${esc(s.kind)} <span class="mono">${esc(s.name)}</span></h3><div class="muted mono">${esc(s.file)}:${s.line}-${s.end}</div>${s.changed ? '<div class="status modified" style="display:inline-block;margin-top:4px">changed</div>' : ''}
        <div class="toolbar"><button class="small" id="gpOpen">Open</button><button class="small ghost" id="gpExplain">Explain why it exists</button></div>
        <div class="side-title">Used by (${callers.length})</div><div class="list">${callers.map((x) => `<div class="item" data-sym="${esc(x)}"><div class="title mono">${esc(lab(x))}</div></div>`).join('')}</div>
        <div class="side-title">Uses (${calls.length})</div><div class="list">${calls.map((x) => `<div class="item" data-sym="${esc(x)}"><div class="title mono">${esc(lab(x))}</div></div>`).join('')}</div>`;
      $('#gpOpen', panel).onclick = () => openInExplore(s.file, s.line);
      $('#gpExplain', panel).onclick = guard(async () => { await openInExplore(s.file, s.line, s.end); await startExplain(s.file, s.line, s.end, ''); });
      $$('[data-sym]', panel).forEach((i) => { i.onclick = () => { if (graphView.focus(i.dataset.sym)) showGraphPanel(graphView.byId.get(i.dataset.sym)); }; });
    }
    $$('[data-f]', panel).forEach((i) => { i.onclick = () => { if (graphView.focus(i.dataset.f)) showGraphPanel(graphView.byId.get(i.dataset.f)); else openInExplore(i.dataset.f, null); }; });
  }

  // ─────────────────────────── explore & explain ───────────────────────────
  async function loadExplore() {
    if (!S.files.length || S.filesPid !== S.pid) { S.files = await api('GET', 'files'); S.filesPid = S.pid; }
    renderExploreFiles(); loadExplanations();
  }

  function renderExploreFiles() {
    const q = $('#fileFilter').value.trim().toLowerCase();
    const changed = new Set((S.changes?.files || []).map((f) => f.path));
    const list = S.files.filter((f) => !q || f.toLowerCase().includes(q)).slice(0, 600);
    $('#exploreFiles').innerHTML = list.map((f) => `<div class="item ${S.explore.file === f ? 'active' : ''}" data-f="${esc(f)}"><div class="title mono">${changed.has(f) ? '<span class="status modified">●</span> ' : ''}${esc(f)}</div></div>`).join('');
    $$('#exploreFiles .item').forEach((i) => { i.onclick = () => openInExplore(i.dataset.f, null); });
  }
  $('#fileFilter').oninput = debounce(renderExploreFiles, 150);

  $('#searchInput').oninput = debounce(guard(async () => {
    const q = $('#searchInput').value; if (q.length < 2) { $('#searchResults').innerHTML = ''; return; }
    const res = await api('GET', `search?${qs({ q, regex: $('#searchRegex').checked ? '1' : '' })}`);
    $('#searchResults').innerHTML = res.map((r) => `<div class="item" data-f="${esc(r.file)}" data-l="${r.line}"><div class="title">${esc(r.file)}:${r.line}</div><div class="meta">${esc(r.text.trim().slice(0, 120))}</div></div>`).join('') || '<div class="muted">No matches.</div>';
    $$('#searchResults .item').forEach((i) => { i.onclick = () => openInExplore(i.dataset.f, +i.dataset.l); });
  }), 300);
  $('#searchRegex').onchange = () => $('#searchInput').oninput();

  async function openInExplore(file, line, endLine) {
    if (S.view !== 'explore') showView('explore');
    const d = await api('GET', `file?${qs({ path: file })}`).catch((e) => { toast(e.message, 'err'); return null; });
    if (!d) return;
    S.explore = { file, rev: null, text: d.text, comments: d.comments, sel: line ? { line, endLine: endLine || line } : null };
    renderExploreFiles(); renderCode();
    if (line) setTimeout(() => $(`#codeView tr[data-no="${line}"]`)?.scrollIntoView({ block: 'center' }), 30);
  }
  async function reloadExploreFile() { const d = await api('GET', `file?${qs({ path: S.explore.file })}`); S.explore.text = d.text; S.explore.comments = d.comments; renderCode(); }

  function renderCode() {
    const ex = S.explore; const lines = ex.text.split('\n');
    const changedFile = S.changes?.files.find((f) => f.path === ex.file);
    const changedLines = new Set(); if (changedFile && S.target === WT) changedFile.hunks.forEach((h) => h.lines.forEach((l) => { if (l.type === 'add') changedLines.add(l.newNo); }));
    const cmts = ex.comments.filter((c) => (c.target === 'FILE' || c.target === WT) && (c.side || 'new') === 'new');
    $('#codeHeader').className = 'code-header';
    $('#codeHeader').innerHTML = `<b class="mono">${esc(ex.file)}</b><span class="muted">${lines.length} lines</span><span class="spacer"></span>
      <span id="selInfo" class="muted"></span>
      <input id="explainQ" placeholder="Optional question (e.g. why not use X?)" style="width:240px">
      <button id="explainBtn" disabled>✦ Explain why</button><button id="commentBtn" class="ghost" disabled>Comment</button><button id="graphBtn" class="ghost">Graph</button>`;
    const rows = lines.map((t, i) => {
      const n = i + 1; const here = cmts.filter((c) => c.endLine === n);
      const sel = ex.sel && n >= ex.sel.line && n <= ex.sel.endLine;
      return `<tr data-side="new" data-no="${n}" class="${sel ? 'sel' : ''} ${here.length ? 'has-comment' : ''} ${changedLines.has(n) ? 'changed-line' : ''}"><td class="ln">${n}</td><td class="code">${esc(t)}</td></tr>${here.length ? `<tr class="anno"><td colspan="2">${here.map((c) => commentHtml(c)).join('')}</td></tr>` : ''}`;
    });
    $('#codeView').innerHTML = `<table class="diff selectable" data-file="${esc(ex.file)}"><colgroup><col style="width:56px"><col></colgroup>${rows.join('')}</table>`;
    const updateSel = () => {
      const s = ex.sel; $('#explainBtn').disabled = !s; $('#commentBtn').disabled = !s;
      $('#selInfo').textContent = s ? `lines ${s.line}-${s.endLine}` : 'select lines →';
    };
    updateSel();
    bindLineSelection($('#codeView'), (sel) => { ex.sel = { line: sel.line, endLine: sel.endLine }; updateSel(); });
    // text selection → line range
    $('#codeView').onmouseup = () => {
      const s = window.getSelection(); if (!s || s.isCollapsed) return;
      const rowOf = (node) => (node.nodeType === 1 ? node : node.parentElement)?.closest('tr[data-no]');
      const a = rowOf(s.anchorNode); const b = rowOf(s.focusNode); if (!a || !b) return;
      const x = +a.dataset.no; const y = +b.dataset.no;
      ex.sel = { line: Math.min(x, y), endLine: Math.max(x, y) };
      $$('#codeView tr').forEach((r) => r.classList.toggle('sel', +r.dataset.no >= ex.sel.line && +r.dataset.no <= ex.sel.endLine));
      updateSel();
    };
    $('#explainBtn').onclick = guard(() => startExplain(ex.file, ex.sel.line, ex.sel.endLine, $('#explainQ').value.trim()));
    $('#commentBtn').onclick = () => {
      const code = lines.slice(ex.sel.line - 1, ex.sel.endLine).join('\n');
      openComposer({ file: ex.file, line: ex.sel.line, endLine: ex.sel.endLine, side: 'new', code, target: 'FILE' }, $('#commentBtn'));
    };
    $('#graphBtn').onclick = () => { S.graphFocus = ex.file; showView('graph'); };
    bindCommentActions($('#codeView'));
  }

  async function startExplain(file, start, end, question) {
    const job = await api('POST', 'explain', { file, start, end, question });
    S.pendingExplain = job.id;
    $('#explainCurrent').className = 'md';
    $('#explainCurrent').innerHTML = `<p><span class="spinner"></span> Explaining <span class="mono">${esc(file)}:${start}-${end}</span>…</p><p class="muted">Reading git blame, commits and callers${S.project.agent.active ? `, then asking ${esc(S.project.agent.active)}` : ''}.</p>`;
  }

  async function loadExplanations() {
    const list = await api('GET', 'explanations');
    $('#explainHistory').innerHTML = list.slice(0, 60).map((e) => `<div class="item" data-id="${esc(e.id)}"><div class="title mono">${e.file ? `${esc(e.file)}:${e.start}-${e.end}` : '(selection, not in repo)'}</div><div class="meta"><span>${ago(e.createdAt)}</span><span>${esc(e.provider)}</span>${e.source ? `<span>⌃⌘S · ${esc(e.source)}</span>` : ''}${e.question ? `<span>“${esc(e.question.slice(0, 40))}”</span>` : ''}</div></div>`).join('') || '<div class="muted">None yet.</div>';
    $$('#explainHistory .item').forEach((i) => { i.onclick = guard(() => showExplanation(i.dataset.id)); });
  }

  async function showExplanation(id) {
    const e = await api('GET', `explanations/${id}`);
    $('#explainCurrent').className = 'md';
    $('#explainCurrent').innerHTML = `<div class="toolbar" style="margin-top:0">${e.file ? `<span class="mono">${esc(e.file)}:${e.start}-${e.end}</span><button class="small ghost" id="exGo">Open lines</button>` : ''}${e.source ? `<span class="muted">from ${esc(e.source)}</span>` : ''}<span class="spacer"></span><button class="small danger" id="exDel">Delete</button></div>
      ${e.question ? `<p class="muted">Q: ${esc(e.question)}</p>` : ''}<pre><code>${esc(e.code.slice(0, 3000))}</code></pre>${md(e.markdown)}
      ${e.history?.length ? `<div class="side-title">Commits behind these lines</div>${e.history.map((h) => `<div class="item"><div class="title">${esc(h.subject)}</div><div class="meta"><span class="mono">${esc(h.sha.slice(0, 8))}</span><span>${esc(h.author)}</span><span>${esc((h.date || '').slice(0, 10))}</span></div></div>`).join('')}` : ''}`;
    if (e.file) $('#exGo').onclick = () => openInExplore(e.file, e.start, e.end);
    $('#exDel').onclick = guard(async () => { await api('DELETE', `explanations/${id}`); $('#explainCurrent').innerHTML = ''; loadExplanations(); });
  }

  // ─────────────────────────── reviews ───────────────────────────
  async function loadReviews() {
    const list = await api('GET', 'reviews');
    S.reviews = list;
    $('#reviewList').innerHTML = list.map((r) => `<div class="item ${S.reviewsSel === r.id ? 'active' : ''}" data-id="${esc(r.id)}"><div class="title">${esc({ review: 'AI review', qa: 'QA analysis', static: 'Static checks' }[r.kind] || r.kind)} · ${esc(targetLabel(r.target))}</div>
      <div class="meta"><span>${ago(r.createdAt)}</span><span>${r.trigger === 'auto' ? 'auto' : 'manual'}</span><span>${(r.findings || []).length} finding(s)</span>${r.verdict ? `<span>${esc(r.verdict)}</span>` : ''}</div></div>`).join('') || '<div class="muted">No reviews yet.</div>';
    $$('#reviewList .item').forEach((i) => { i.onclick = () => { S.reviewsSel = i.dataset.id; loadReviews(); }; });
    const r = list.find((x) => x.id === S.reviewsSel) || null;
    if (!r) return;
    const tp = r.testPlan || [];
    $('#reviewDetail').innerHTML = `<div class="target-head"><h2>${esc({ review: 'AI review', qa: 'QA analysis', static: 'Static checks' }[r.kind] || r.kind)} — ${esc(targetLabel(r.target))}</h2>
      <div class="muted">${new Date(r.createdAt).toLocaleString()} · ${esc(r.provider || '')}${r.skill?.source ? ` · skill: <span class="mono">${esc(r.skill.source)}</span>` : ''} · ${r.trigger}</div>
      ${r.omitted?.length ? `<div class="finding sev-Minor">Diff was too large; these files were not sent inline: ${esc(r.omitted.join(', '))}</div>` : ''}
      <div class="toolbar"><button class="small ghost" id="rvGo">Open target</button><button class="small danger" id="rvDel">Delete</button></div></div>
      ${(r.findings || []).length ? `<h3>Findings</h3>${r.findings.map((f) => findingHtml({ ...f, kind: r.kind })).join('')}` : ''}
      ${tp.length ? `<h3>Test plan</h3><table class="simple"><tr><th>Case</th><th>Kind</th><th>Auto</th><th>Steps</th><th>Expected</th></tr>${tp.map((t) => `<tr><td>${esc(t.case)}</td><td>${esc(t.kind || '')}</td><td>${t.automated ? '✓' : ''}</td><td>${esc(t.steps || '')}</td><td>${esc(t.expected || '')}</td></tr>`).join('')}</table>` : ''}
      <h3>Report</h3><div class="card md">${md(r.output || '')}</div>`;
    $('#rvGo').onclick = guard(async () => { showView('changes'); await setTarget(r.target); });
    $('#rvDel').onclick = guard(async () => { await api('DELETE', `reviews/${r.id}`); S.reviewsSel = null; $('#reviewDetail').innerHTML = ''; loadReviews(); });
  }

  // ─────────────────────────── comments ───────────────────────────
  async function loadComments() {
    await refreshCommentCount();
    const st = $('#cfStatus').value; const ty = $('#cfType').value; const tx = $('#cfText').value.trim().toLowerCase();
    const list = S.allComments.filter((c) => (st === 'active' ? !['resolved', 'applied'].includes(c.status) : !st || c.status === st)
      && (!ty || c.type === ty) && (!tx || `${c.file} ${c.body}`.toLowerCase().includes(tx)));
    $('#commentList').innerHTML = list.map((c) => commentHtml(c, { full: true })).join('') || '<div class="empty-state">No comments. Click a line number in a diff or file to add one.</div>';
    bindCommentActions($('#commentList'));
  }
  ['#cfStatus', '#cfType'].forEach((s) => { $(s).onchange = guard(loadComments); });
  $('#cfText').oninput = debounce(guard(loadComments), 200);

  // ─────────────────────────── settings ───────────────────────────
  function renderSettings() {
    const p = S.project; const s = p.settings; const a = s.autoCheck;
    const chk = (path, val, label) => `<label class="inline"><input type="checkbox" data-path="${path}" ${val ? 'checked' : ''}> ${label}</label>`;
    $('#settingsContent').innerHTML = `
      <div class="card"><h3>Project</h3><div class="grid2"><label>Repository</label><span class="mono">${esc(p.root)}</span><label>Review data</label><span class="mono">${esc(p.storeDir)}</span><label>Git user</label><span>${esc(p.user)}</span></div></div>
      <div class="card"><h3>AI agent</h3><div class="grid2">
        <label>Provider</label><select data-path="provider">${['auto', ...p.agent.providers.map((x) => x.id), 'none'].map((id) => { const pr = p.agent.providers.find((x) => x.id === id); return `<option value="${id}" ${s.provider === id ? 'selected' : ''}>${id}${pr ? ` — ${pr.name}${pr.available ? ' ✓' : ' (not available)'}` : id === 'auto' ? ' — first available' : ' — history & static checks only'}</option>`; }).join('')}</select>
        <label>Active now</label><span>${p.agent.active ? `<span class="badge ok">${esc(p.agent.active)}</span>` : '<span class="badge off">none — set ANTHROPIC_API_KEY (and npm install @anthropic-ai/sdk) or install Claude Code CLI</span>'}</span>
        <label>Model</label><input data-path="model" value="${esc(s.model)}">
        <label>Effort</label><select data-path="effort">${['low', 'medium', 'high', 'xhigh', 'max'].map((e) => `<option ${s.effort === e ? 'selected' : ''}>${e}</option>`).join('')}</select>
        <label>Claude CLI path</label><input data-path="claudePath" value="${esc(s.claudePath)}" placeholder="auto-detect">
        <label>Agent timeout (s)</label><input type="number" data-path="agentTimeoutSec" value="${s.agentTimeoutSec}">
        <label>Max diff sent (chars)</label><input type="number" data-path="maxDiffChars" value="${s.maxDiffChars}">
      </div></div>
      <div class="card"><h3>Skills (agents)</h3><p class="muted">Your own Claude Code agents are used first: <span class="mono">&lt;repo&gt;/.claude/agents/&lt;name&gt;.md</span>, then <span class="mono">~/.claude/agents/&lt;name&gt;.md</span> (or <span class="mono">skills/&lt;name&gt;/SKILL.md</span>), then the built-in generic ones. Set a path to override.</p>
        <table class="simple"><tr><th>Slot</th><th>Agent</th><th>Resolved from</th><th>Override path</th></tr>
        ${p.skills.map((k) => `<tr><td>${esc(k.slot)}</td><td>${esc(k.name)}</td><td class="mono">${esc(k.source || '—')}${k.builtin ? ' <span class="badge">built-in</span>' : ''}</td><td><input data-path="skills.${k.slot}" value="${esc(s.skills[k.slot] === 'auto' ? '' : s.skills[k.slot])}" placeholder="auto"></td></tr>`).join('')}</table></div>
      <div class="card"><h3>Auto-check</h3><div class="grid2">
        <label>Enabled</label><div>${chk('autoCheck.enabled', a.enabled, 'run checks automatically')}</div>
        <label>On every new commit</label><div class="checks">${chk('autoCheck.onCommit.why', a.onCommit.why, 'write why-notes')}${chk('autoCheck.onCommit.static', a.onCommit.static, 'static checks')}${chk('autoCheck.onCommit.review', a.onCommit.review, 'AI review')}${chk('autoCheck.onCommit.qa', a.onCommit.qa, 'QA analysis')}</div>
        <label>On working-tree edits</label><div class="checks">${chk('autoCheck.onWorkingChanges.static', a.onWorkingChanges.static, 'static checks')}${chk('autoCheck.onWorkingChanges.review', a.onWorkingChanges.review, 'AI review')}${chk('autoCheck.onWorkingChanges.qa', a.onWorkingChanges.qa, 'QA analysis')}</div>
        <label>Wait after last edit (s)</label><input type="number" data-path="autoCheck.debounceSec" value="${a.debounceSec}">
        <label>Poll interval (s)</label><input type="number" data-path="autoCheck.pollSec" value="${a.pollSec}">
      </div></div>
      <div class="card"><h3>Logic graph</h3><div class="grid2"><label>Max files</label><input type="number" data-path="graph.maxFiles" value="${s.graph.maxFiles}"><label>Exclude (one glob per line)</label><textarea data-path="graph.exclude" data-lines>${esc(s.graph.exclude.join('\n'))}</textarea></div></div>
      <div class="card"><h3>Extensions</h3><p class="muted">Drop extension files into <span class="mono">~/.code-reviewer/extensions/</span> (all projects) or <span class="mono">&lt;repo&gt;/.code-reviewer/extensions/</span> (needs trust below). See <span class="mono">examples/extensions/team-rules.js</span>.</p>
        <div>${chk('trustProjectExtensions', s.trustProjectExtensions, 'load extensions from this repository (runs its code)')}</div>
        <table class="simple" style="margin-top:8px"><tr><th>Extension</th><th>Source</th><th>Contributes</th></tr>${p.extensions.map((e) => `<tr><td><b>${esc(e.name)}</b><div class="muted">${esc(e.description)}</div></td><td>${esc(e.source)}</td><td class="mono">${e.contributes.map(esc).join('<br>')}</td></tr>`).join('')}</table>
        ${p.errors.length ? `<div class="finding sev-Major">${p.errors.map((e) => `${esc(e.file)}: ${esc(e.error)}`).join('<br>')}</div>` : ''}
        <div class="toolbar"><button class="ghost small" id="reloadExt">Reload extensions</button></div></div>
      <div class="card"><div class="toolbar" style="margin-top:0"><label class="inline">Save to <select id="saveScope"><option value="project">this project</option><option value="global">all projects (~/.code-reviewer/config.json)</option></select></label><button id="saveSettings">Save settings</button></div></div>`;
    $('#reloadExt').onclick = guard(async () => { S.project = await api('POST', 'reload-extensions'); renderHeader(); renderSettings(); toast('Extensions reloaded.', 'ok'); });
    $('#saveSettings').onclick = guard(async () => {
      const patch = {};
      $$('[data-path]', $('#settingsContent')).forEach((i) => {
        let v = i.type === 'checkbox' ? i.checked : i.type === 'number' ? +i.value : i.hasAttribute('data-lines') ? i.value.split('\n').map((x) => x.trim()).filter(Boolean) : i.value;
        if (i.dataset.path.startsWith('skills.') && !v) v = 'auto';
        const keys = i.dataset.path.split('.'); let o = patch;
        keys.slice(0, -1).forEach((k) => { o = o[k] = o[k] || {}; }); o[keys[keys.length - 1]] = v;
      });
      S.project = await api('POST', 'settings', { patch, scope: $('#saveScope').value });
      renderHeader(); renderSettings(); S.graph = null; toast('Settings saved.', 'ok');
    });
  }

  // ─────────────────────────── jobs & live events ───────────────────────────
  function renderJobs() {
    const jobs = [...S.jobs.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const active = jobs.filter((j) => j.status === 'running' || j.status === 'queued').length;
    $('#jobsSpinner').classList.toggle('hidden', !active);
    $('#jobsCount').textContent = active || '';
    $('#jobsPanel').innerHTML = jobs.slice(0, 40).map((j) => `<div class="job ${j.status}"><div><b>${esc(j.title)}</b> <span class="jstatus">${esc(j.status)}</span> <span class="muted">${ago(j.createdAt)}</span></div>
      ${j.error ? `<div class="jlog" style="color:var(--err)">${esc(j.error.slice(0, 800))}</div>` : j.log?.length && j.status === 'running' ? `<div class="jlog">${esc(j.log.slice(-3).join('\n'))}</div>` : ''}</div>`).join('') || '<div class="muted">No jobs yet.</div>';
  }
  $('#jobsBtn').onclick = (e) => { e.stopPropagation(); $('#jobsPanel').classList.toggle('hidden'); renderJobs(); };
  document.addEventListener('click', (e) => { if (!$('#jobsPanel').contains(e.target) && e.target !== $('#jobsBtn')) $('#jobsPanel').classList.add('hidden'); });

  function onJob(j) {
    const prev = S.jobs.get(j.id); S.jobs.set(j.id, j); renderJobs();
    if (!prev || prev.status === j.status || (j.status !== 'done' && j.status !== 'failed')) return;
    if (j.project && j.project !== S.pid) return;
    if (j.status === 'failed') { toast(`${j.title} failed:\n${j.error}`, 'err'); if (j.kind === 'explain' && S.pendingExplain === j.id) $('#explainCurrent').innerHTML = `<p style="color:var(--err)">${esc(j.error)}</p>`; return; }
    toast(`${j.title} — done`, 'ok');
    if (j.kind === 'explain') { loadExplanations(); if (S.pendingExplain === j.id) showExplanation(j.result.explanationId); }
    if (['review', 'qa', 'static'].includes(j.kind) || j.kind.startsWith('review')) { if (S.view === 'reviews') { S.reviewsSel = j.result?.reviewId; loadReviews(); } }
  }

  function onData(e) {
    if (e.project !== S.pid) return;
    if (e.what === 'repo') { loadCommits(); if (S.target === WT) reloadChanges(); S.graph = null; if (S.view === 'graph') loadGraph(); if (S.view === 'explore' && S.explore.file) reloadExploreFile().catch(() => {}); return; }
    if (['notes', 'reviews', 'comments'].includes(e.what) && S.view === 'changes' && (!e.target || e.target === S.target)) reloadChanges();
    if (e.what === 'comments') { refreshCommentCount(); if (S.view === 'comments') loadComments(); if (S.view === 'explore' && S.explore.file) reloadExploreFile().catch(() => {}); }
    if (e.what === 'reviews' && S.view === 'reviews') loadReviews();
  }

  function connectEvents() {
    const es = new EventSource('/api/events');
    es.onmessage = (m) => {
      const e = JSON.parse(m.data);
      if (e.type === 'hello') { e.jobs.forEach((j) => S.jobs.set(j.id, j)); renderJobs(); }
      if (e.type === 'job') onJob(e.job);
      if (e.type === 'data') onData(e);
      if (e.type === 'snippet' && S.pid) window.CR.focusSnippet(e);
    };
    es.onerror = () => { es.close(); setTimeout(connectEvents, 3000); };
  }

  // ─────────────────────── ⌃⌘S: analyze a selection ───────────────────────
  /** Show the analysis of a selection that came from anywhere (desktop app hotkey, CLI, this page). */
  async function focusSnippet({ project, jobId, file, start, end, found }) {
    if (!jobId || S.lastSnippet === jobId) return;
    S.lastSnippet = jobId;
    if (project && project !== S.pid) { $('#projectSelect').value = project; await selectProject(project); }
    showView('explore');
    if (found && file) await openInExplore(file, +start, +end);
    const job = S.jobs.get(jobId);
    if (job?.status === 'done') return showExplanation(job.result.explanationId);
    S.pendingExplain = jobId;
    $('#explainCurrent').className = 'md';
    $('#explainCurrent').innerHTML = found
      ? `<p><span class="spinner"></span> Found your selection in <span class="mono">${esc(file)}:${start}-${end}</span>. Explaining…</p>`
      : '<p><span class="spinner"></span> This code is not in the open repositories. Explaining it from the code alone…</p>';
    toast(found ? `Selection found in ${file}:${start}-${end}` : 'Selection not found in open repositories — explaining the code alone.');
  }

  async function pageHotkey() {
    const sel = window.getSelection(); const text = sel && !sel.isCollapsed ? sel.toString() : '';
    const inCode = text && sel.anchorNode && $('#codeView').contains(sel.anchorNode);
    if (S.view === 'explore' && S.explore.file && S.explore.sel && (!text || inCode)) {
      return startExplain(S.explore.file, S.explore.sel.line, S.explore.sel.endLine, $('#explainQ')?.value.trim() || '');
    }
    if (!text.trim()) return toast('Select some code first, then press ⌃⌘S (Ctrl+Alt+S on Windows/Linux).');
    const out = await http('POST', '/api/snippet', { text, source: 'Code Reviewer', project: S.pid });
    await focusSnippet(out);
  }
  window.CR = { hotkey: guard(pageHotkey), focusSnippet: guard(focusSnippet) };
  document.addEventListener('keydown', (e) => {
    const k = e.key.toLowerCase();
    if (k === 's' && ((e.ctrlKey && e.metaKey) || (e.ctrlKey && e.altKey && !e.metaKey))) { e.preventDefault(); window.CR.hotkey(); }
  });

  function routeHash() {
    const m = location.hash.match(/^#analyze\?(.*)$/);
    if (!m) return;
    const q = Object.fromEntries(new URLSearchParams(m[1]));
    history.replaceState(null, '', location.pathname);
    window.CR.focusSnippet({ project: q.p, jobId: q.j, file: q.f, start: q.s, end: q.e, found: q.found === '1' });
  }
  window.addEventListener('hashchange', routeHash);

  // ─────────────────────────── boot ───────────────────────────
  connectEvents();
  loadProjects().then(routeHash).catch((e) => toast(e.message, 'err'));
})();
