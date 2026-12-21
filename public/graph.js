/* Dependency-free SVG graph view: force layout, zoom/pan, drag, hover-highlight. */
(function () {
  const NS = 'http://www.w3.org/2000/svg';
  const STATUS_COLOR = { added: '#22c55e', modified: '#f59e0b', deleted: '#ef4444', renamed: '#38bdf8' };
  const hue = (s) => { let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h % 360; };
  const el = (tag, attrs = {}) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; };

  class GraphView {
    constructor(svg, { onSelect, onOpen } = {}) {
      this.svg = svg; this.onSelect = onSelect; this.onOpen = onOpen;
      this.view = { x: 0, y: 0, k: 1 }; this.nodes = []; this.edges = []; this.raf = null;
      this.root = el('g'); this.edgeLayer = el('g'); this.nodeLayer = el('g');
      this.root.append(this.edgeLayer, this.nodeLayer); svg.append(this.root);
      this.bindPanZoom();
    }

    static colorFor(n) { return n.changed ? STATUS_COLOR[n.changed] || '#f59e0b' : `hsl(${hue(n.group || '')} 25% 55%)`; }

    setData(nodes, edges) {
      cancelAnimationFrame(this.raf);
      const W = this.svg.clientWidth || 1000; const H = this.svg.clientHeight || 700;
      const groups = [...new Set(nodes.map((n) => n.group || ''))];
      const byId = new Map();
      nodes.forEach((n, i) => {
        const gi = groups.indexOf(n.group || ''); const a = (gi / Math.max(1, groups.length)) * Math.PI * 2;
        const R = Math.min(W, H) * 0.35;
        n.x = W / 2 + Math.cos(a) * R + (Math.random() - 0.5) * 80; n.y = H / 2 + Math.sin(a) * R + (Math.random() - 0.5) * 80;
        n.vx = 0; n.vy = 0; n.r = n.r || 6; byId.set(n.id, n);
      });
      this.nodes = nodes; this.byId = byId;
      this.edges = edges.map((e) => ({ ...e, s: byId.get(e.from), t: byId.get(e.to) })).filter((e) => e.s && e.t && e.s !== e.t);
      this.adj = new Map(nodes.map((n) => [n.id, new Set()]));
      for (const e of this.edges) { this.adj.get(e.s.id).add(e.t.id); this.adj.get(e.t.id).add(e.s.id); }
      this.draw(); this.view = { x: 0, y: 0, k: 1 }; this.applyView();
      this.alpha = 1; this.simulate();
    }

    simulate() {
      const n = this.nodes.length; const W = this.svg.clientWidth || 1000; const H = this.svg.clientHeight || 700;
      const k = Math.sqrt((W * H) / Math.max(1, n)) * 0.55;
      const step = () => {
        const nodes = this.nodes;
        for (let i = 0; i < n; i++) {
          const a = nodes[i];
          for (let j = i + 1; j < n; j++) {
            const b = nodes[j]; let dx = a.x - b.x; let dy = a.y - b.y; let d2 = dx * dx + dy * dy;
            if (d2 > 250000) continue;
            if (d2 < 0.01) { dx = Math.random(); dy = Math.random(); d2 = 1; }
            const f = (k * k) / d2 * 0.08 * this.alpha; a.vx += dx * f; a.vy += dy * f; b.vx -= dx * f; b.vy -= dy * f;
          }
        }
        for (const e of this.edges) {
          const dx = e.t.x - e.s.x; const dy = e.t.y - e.s.y; const d = Math.sqrt(dx * dx + dy * dy) || 1;
          const f = (d - k) / d * 0.04 * this.alpha * (e.weight ? Math.min(3, 1 + Math.log(e.weight)) : 1);
          e.s.vx += dx * f; e.s.vy += dy * f; e.t.vx -= dx * f; e.t.vy -= dy * f;
        }
        for (const a of nodes) {
          a.vx += (W / 2 - a.x) * 0.006 * this.alpha; a.vy += (H / 2 - a.y) * 0.006 * this.alpha;
          if (a === this.dragging) { a.vx = a.vy = 0; continue; }
          a.vx *= 0.6; a.vy *= 0.6; a.x += Math.max(-30, Math.min(30, a.vx)); a.y += Math.max(-30, Math.min(30, a.vy));
        }
      };
      const tick = () => {
        const per = n > 600 ? 1 : n > 200 ? 2 : 4;
        for (let i = 0; i < per; i++) step();
        this.alpha *= 0.972; this.position();
        if (this.alpha > 0.03) this.raf = requestAnimationFrame(tick); else this.fit();
      };
      this.raf = requestAnimationFrame(tick);
    }

    draw() {
      this.edgeLayer.replaceChildren(); this.nodeLayer.replaceChildren();
      for (const e of this.edges) {
        e.el = el('line', { class: `gedge${e.hot ? ' hot' : ''}` });
        if (e.weight > 1) e.el.setAttribute('stroke-width', Math.min(5, 1 + Math.log(e.weight)));
        this.edgeLayer.append(e.el);
      }
      const many = this.nodes.length > 120;
      for (const n of this.nodes) {
        const g = el('g', { class: `gnode${n.changed ? ' changed' : ''}` });
        const c = el('circle', { r: n.r, fill: GraphView.colorFor(n) });
        if (n.changed) c.setAttribute('stroke', STATUS_COLOR[n.changed] || '#f59e0b');
        const t = el('text', { x: n.r + 3, y: 3 }); t.textContent = n.label;
        if (many && !n.changed) t.style.display = 'none';
        const title = el('title'); title.textContent = n.tooltip || n.id;
        g.append(c, t, title); n.el = g; n.textEl = t;
        g.addEventListener('mouseenter', () => this.hover(n));
        g.addEventListener('mouseleave', () => this.hover(null));
        g.addEventListener('click', (ev) => { ev.stopPropagation(); this.select(n.id); this.onSelect?.(n); });
        g.addEventListener('dblclick', (ev) => { ev.stopPropagation(); this.onOpen?.(n); });
        g.addEventListener('mousedown', (ev) => { ev.stopPropagation(); this.dragging = n; this.dragStart = this.toGraph(ev); });
        this.nodeLayer.append(g);
      }
    }

    position() {
      for (const e of this.edges) { e.el.setAttribute('x1', e.s.x); e.el.setAttribute('y1', e.s.y); e.el.setAttribute('x2', e.t.x); e.el.setAttribute('y2', e.t.y); }
      for (const n of this.nodes) n.el.setAttribute('transform', `translate(${n.x},${n.y})`);
    }

    hover(n) {
      const keep = n ? new Set([n.id, ...this.adj.get(n.id)]) : null;
      for (const m of this.nodes) {
        m.el.classList.toggle('dim', !!keep && !keep.has(m.id));
        if (m.textEl) m.textEl.style.display = (!keep && this.labelsHidden(m)) || (keep && !keep.has(m.id) && this.labelsHidden(m)) ? 'none' : '';
      }
      for (const e of this.edges) e.el.classList.toggle('dim', !!keep && !(e.s.id === n.id || e.t.id === n.id));
    }

    labelsHidden(m) { return this.nodes.length > 120 && !m.changed && this.view.k < 1.6 && m.id !== this.selected; }

    select(id) {
      this.selected = id;
      for (const m of this.nodes) m.el.classList.toggle('focus', m.id === id);
    }

    focus(id) {
      const n = this.byId?.get(id); if (!n) return false;
      this.select(id);
      const W = this.svg.clientWidth; const H = this.svg.clientHeight;
      this.view.k = Math.max(this.view.k, 1.5); this.view.x = W / 2 - n.x * this.view.k; this.view.y = H / 2 - n.y * this.view.k;
      this.applyView(); return true;
    }

    fit() {
      if (!this.nodes.length) return;
      const xs = this.nodes.map((n) => n.x); const ys = this.nodes.map((n) => n.y);
      const minX = Math.min(...xs) - 40; const maxX = Math.max(...xs) + 120; const minY = Math.min(...ys) - 40; const maxY = Math.max(...ys) + 40;
      const W = this.svg.clientWidth; const H = this.svg.clientHeight;
      const k = Math.min(2, W / (maxX - minX), H / (maxY - minY));
      this.view = { k, x: (W - (maxX + minX) * k) / 2, y: (H - (maxY + minY) * k) / 2 };
      this.applyView();
    }

    applyView() {
      this.root.setAttribute('transform', `translate(${this.view.x},${this.view.y}) scale(${this.view.k})`);
      for (const m of this.nodes) if (m.textEl) m.textEl.style.display = this.labelsHidden(m) ? 'none' : '';
    }

    toGraph(ev) { const r = this.svg.getBoundingClientRect(); return { x: (ev.clientX - r.left - this.view.x) / this.view.k, y: (ev.clientY - r.top - this.view.y) / this.view.k }; }

    bindPanZoom() {
      let pan = null;
      this.svg.addEventListener('wheel', (ev) => {
        ev.preventDefault();
        const r = this.svg.getBoundingClientRect(); const mx = ev.clientX - r.left; const my = ev.clientY - r.top;
        const f = Math.exp(-ev.deltaY * 0.0015); const k = Math.max(0.05, Math.min(8, this.view.k * f));
        this.view.x = mx - (mx - this.view.x) * (k / this.view.k); this.view.y = my - (my - this.view.y) * (k / this.view.k); this.view.k = k;
        this.applyView();
      }, { passive: false });
      this.svg.addEventListener('mousedown', (ev) => { pan = { x: ev.clientX, y: ev.clientY, vx: this.view.x, vy: this.view.y }; this.svg.classList.add('panning'); });
      window.addEventListener('mousemove', (ev) => {
        if (this.dragging) { const p = this.toGraph(ev); this.dragging.x = p.x; this.dragging.y = p.y; this.position(); return; }
        if (!pan) return;
        this.view.x = pan.vx + ev.clientX - pan.x; this.view.y = pan.vy + ev.clientY - pan.y; this.applyView();
      });
      window.addEventListener('mouseup', () => { pan = null; this.dragging = null; this.svg.classList.remove('panning'); });
      this.svg.addEventListener('click', () => { this.select(null); this.onSelect?.(null); });
    }
  }
  window.GraphView = GraphView;
})();
