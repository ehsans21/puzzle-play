// Jigsaw engine: canvas rendering, touch/mouse dragging, snapping, pinch-zoom.
// Board coordinates: every piece cell is PW (=100) wide; the board origin is (0,0).

const PW = 100;
const TAB = 0.1;      // knob size (fraction of edge)
const JIT = 0.04;     // shape randomness
const BOARD = -1;     // group id of pieces locked on the board

export function gridFor(n, aspect) {
  let best = null, bestScore = Infinity;
  for (let cols = 2; cols <= 40; cols++) for (let rows = 2; rows <= 40; rows++) {
    const score = Math.abs(cols * rows - n) / n + 0.5 * Math.abs(Math.log(aspect * rows / cols));
    if (score < bestScore) { bestScore = score; best = { cols, rows }; }
  }
  return best;
}

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ease = t => 1 - Math.pow(1 - t, 3);

export class Puzzle {
  constructor(canvas, img, { cols, rows, seed, rotate }, saved, hooks = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.img = img;
    this.cols = cols; this.rows = rows; this.seed = seed;
    this.rotate = !!rotate;   // challenge mode: pieces start turned, tap to turn
    this.spins = [];
    this.hooks = hooks;
    this.pw = PW;
    this.ph = PW * (img.height / rows) / (img.width / cols);
    this.S = Math.min(this.pw, this.ph);
    this.m = this.S * 0.42;                 // sprite margin (knobs + shadow)
    this.bw = cols * this.pw; this.bh = rows * this.ph;
    this.N = cols * rows;
    this.zoom = 1; this.pan = { x: 0, y: 0 };
    this.bs = 1; this.bo = { x: 0, y: 0 };
    this.ghost = false;
    this.tweens = [];
    this.flashes = [];
    this.ptrs = new Map();
    this.hitCtx = document.createElement('canvas').getContext('2d');
    this.done = false;

    this._buildShapes();
    this._initPieces(saved);

    this._bind();
    this._ro = new ResizeObserver(() => this.resize());
    this._ro.observe(canvas.parentElement);
    this.resize(!saved);
  }

  /* ---------- geometry ---------- */
  _buildShapes() {
    const R = rng(this.seed);
    const j = () => (R() * 2 - 1) * JIT;
    const mk = () => ({ s: R() < 0.5 ? 1 : -1, a: j(), b: j(), c: j(), d: j(), e: j() });
    const { cols, rows, pw, ph, S } = this;
    const pts = (sx, sy, dx, dy, nx, ny, e) => {
      const P = (u, v) => [sx + u * dx + v * S * nx, sy + u * dy + v * S * ny];
      const t = TAB;
      return [P(0, 0), P(0.2, e.a), P(0.5 + e.b + e.d, -e.c), P(0.5 - t + e.b, t + e.c),
        P(0.5 - 2 * t + e.b - e.d, 3 * t - e.c), P(0.5 + 2 * t + e.b - e.d, 3 * t - e.c),
        P(0.5 + t + e.b, t + e.c), P(0.5 + e.b + e.d, -e.c), P(0.8, e.e), P(1, 0)];
    };
    this.hE = []; this.vE = [];
    for (let r = 0; r < rows - 1; r++) {
      this.hE[r] = [];
      for (let c = 0; c < cols; c++) { const e = mk(); this.hE[r][c] = pts(c * pw, (r + 1) * ph, pw, 0, 0, e.s, e); }
    }
    for (let r = 0; r < rows; r++) {
      this.vE[r] = [];
      for (let c = 0; c < cols - 1; c++) { const e = mk(); this.vE[r][c] = pts((c + 1) * pw, r * ph, 0, ph, e.s, 0, e); }
    }
  }

  _path(r, c) {
    const { pw, ph, cols, rows } = this;
    const ox = c * pw, oy = r * ph;
    const P = new Path2D();
    const add = (pts, rev) => {
      const q = rev ? pts.slice().reverse() : pts;
      for (let i = 1; i < 10; i += 3)
        P.bezierCurveTo(q[i][0] - ox, q[i][1] - oy, q[i + 1][0] - ox, q[i + 1][1] - oy, q[i + 2][0] - ox, q[i + 2][1] - oy);
    };
    P.moveTo(0, 0);
    r === 0 ? P.lineTo(pw, 0) : add(this.hE[r - 1][c], false);
    c === cols - 1 ? P.lineTo(pw, ph) : add(this.vE[r][c], false);
    r === rows - 1 ? P.lineTo(0, ph) : add(this.hE[r][c], true);
    if (c > 0) add(this.vE[r][c - 1], true);
    P.closePath();
    return P;
  }

  _initPieces(saved) {
    this.pieces = [];
    for (let r = 0; r < this.rows; r++) for (let c = 0; c < this.cols; c++) {
      const id = r * this.cols + c;
      this.pieces.push({
        id, r, c, cx: c * this.pw, cy: r * this.ph, x: 0, y: 0, gid: id, rot: 0,
        edge: r === 0 || c === 0 || r === this.rows - 1 || c === this.cols - 1,
        path: this._path(r, c), sprite: null,
      });
    }
    this.z = this.pieces.map(p => p.id);
    if (saved && saved.pos && saved.pos.length === this.N) {
      saved.pos.forEach(([x, y, g, rot], i) => { const p = this.pieces[i]; p.x = x; p.y = y; p.gid = g; p.rot = rot || 0; });
      if (saved.z && saved.z.length === this.N) this.z = saved.z.slice();
      this._restored = true;
    }
    this._rebuildGroups();
  }

  _rebuildGroups() {
    this.groups = new Map();
    for (const p of this.pieces) {
      if (!this.groups.has(p.gid)) this.groups.set(p.gid, { ids: [], locked: p.gid === BOARD });
      this.groups.get(p.gid).ids.push(p.id);
    }
    this._sortZ();
  }

  _sortZ() {
    const locked = this.z.filter(id => this.pieces[id].gid === BOARD);
    const loose = this.z.filter(id => this.pieces[id].gid !== BOARD);
    this.z = locked.concat(loose);
  }

  /* ---------- layout ---------- */
  resize(scatter) {
    if (scatter) this._needScatter = true;
    const el = this.canvas.parentElement;
    const W = el.clientWidth, H = el.clientHeight;
    if (!W || !H) return;
    this.W = W; this.H = H;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    this.canvas.width = Math.round(W * this.dpr);
    this.canvas.height = Math.round(H * this.dpr);
    this.canvas.style.width = W + 'px';
    this.canvas.style.height = H + 'px';

    const { bw, bh } = this;
    const pad = Math.max(10, Math.min(W, H) * 0.03);
    let s = Math.sqrt(0.56 * W * H / (bw * bh));
    // shrink the board until the loose pieces have room around it
    const need = this.N * (this.pw + this.m) * (this.ph + this.m) * 1.15;
    for (let i = 0; i < 6 && (W * H) / (s * s) - bw * bh < need; i++) s *= 0.92;
    if (W / H > 1.25 * (bw / bh)) {           // wide screen: board on the left
      s = Math.min(s, (H - 2 * pad) / bh, (W * 0.76) / bw);
      this.bo = { x: pad, y: (H - bh * s) / 2 };
    } else {                                   // tall screen: board on top
      s = Math.min(s, (W - 2 * pad) / bw, (H * 0.66) / bh);
      this.bo = { x: (W - bw * s) / 2, y: pad };
    }
    this.bs = s;
    this.zoom = 1; this.pan = { x: 0, y: 0 };
    this.V = { l: -this.bo.x / s, t: -this.bo.y / s, r: (W - this.bo.x) / s, b: (H - this.bo.y) / s };

    if (this._needScatter) { this._needScatter = false; this.scatter(); } else this._clampAll();
    this._renderSprites();
    this.dirty = true;
  }

  _spriteRes() {
    const zq = this.zoom > 2.2 ? 3 : this.zoom > 1.2 ? 2 : 1;
    const maxDim = Math.sqrt(24e6 / this.N);
    return Math.min(this.bs * this.dpr * zq, maxDim / (this.pw + 2 * this.m));
  }

  _renderSprites() {
    const res = this._spriteRes();
    if (this._res && Math.abs(res - this._res) < 0.01) return;
    this._res = res;
    const { pw, ph, m, S, img, bw, bh } = this;
    const W = Math.ceil((pw + 2 * m) * res), H = Math.ceil((ph + 2 * m) * res);
    const isx = img.width / bw, isy = img.height / bh;
    for (const p of this.pieces) {
      const cv = p.sprite || (p.sprite = document.createElement('canvas'));
      cv.width = W; cv.height = H;
      const g = cv.getContext('2d');
      g.setTransform(res, 0, 0, res, m * res, m * res);
      // baked drop shadow
      g.save();
      g.shadowColor = 'rgba(0,0,0,.45)';
      g.shadowBlur = 0.06 * S * res;
      g.shadowOffsetY = 0.03 * S * res;
      g.fillStyle = '#000'; g.fill(p.path);
      g.restore();
      // image
      g.save();
      g.clip(p.path);
      const x0 = Math.max(0, p.cx - m), y0 = Math.max(0, p.cy - m);
      const x1 = Math.min(bw, p.cx + pw + m), y1 = Math.min(bh, p.cy + ph + m);
      g.drawImage(img, x0 * isx, y0 * isy, (x1 - x0) * isx, (y1 - y0) * isy, x0 - p.cx, y0 - p.cy, x1 - x0, y1 - y0);
      // bevel
      g.lineWidth = 0.05 * S;
      g.translate(-0.015 * S, -0.015 * S); g.strokeStyle = 'rgba(255,255,255,.38)'; g.stroke(p.path);
      g.translate(0.03 * S, 0.03 * S); g.strokeStyle = 'rgba(0,0,0,.32)'; g.stroke(p.path);
      g.restore();
      g.lineWidth = 0.012 * S; g.strokeStyle = 'rgba(0,0,0,.35)'; g.stroke(p.path);
    }
  }

  _boardRectHit(x, y) {
    const { m, pw, ph } = this;
    return x + pw + m * 0.6 > 0 && x - m * 0.6 < this.bw && y + ph + m * 0.6 > 0 && y - m * 0.6 < this.bh;
  }

  scatter() {
    const R = Math.random;
    const { V, m, pw, ph } = this;
    const xl = V.l + m, xr = V.r - pw - m, yt = V.t + m, yb = V.b - ph - m;
    const placed = [];
    const order = this.pieces.slice().sort(() => R() - 0.5);
    for (const p of order) {
      let best = null, bestD = -Infinity;
      for (let k = 0; k < 40; k++) {
        const x = xl + R() * Math.max(0, xr - xl), y = yt + R() * Math.max(0, yb - yt);
        let d = this._boardRectHit(x, y) ? -1e9 : 1e9;
        if (d > 0) for (const q of placed) { const dd = (q.x - x) ** 2 + (q.y - y) ** 2; if (dd < d) d = dd; }
        if (d > bestD) { bestD = d; best = { x, y }; }
      }
      p.x = best.x; p.y = best.y; p.gid = p.id;
      p.rot = this.rotate ? (R() * 4) | 0 : 0;
      placed.push(best);
    }
    this.z = this.pieces.map(p => p.id).sort(() => R() - 0.5);
    this._rebuildGroups();
    this.done = false;
  }

  /* ---------- groups ---------- */
  _bbox(g) {
    let l = Infinity, t = Infinity, r = -Infinity, b = -Infinity;
    for (const id of g.ids) { const p = this.pieces[id]; l = Math.min(l, p.x); t = Math.min(t, p.y); r = Math.max(r, p.x + this.pw); b = Math.max(b, p.y + this.ph); }
    return { l, t, r, b };
  }

  _clampGroup(g) {
    if (g.locked) return;
    const bb = this._bbox(g), V = this.V, k = this.S * 0.25;
    let dx = 0, dy = 0;
    if (bb.r - bb.l > V.r - V.l) dx = V.l - bb.l; else if (bb.l < V.l - k) dx = V.l - k - bb.l; else if (bb.r > V.r + k) dx = V.r + k - bb.r;
    if (bb.b - bb.t > V.b - V.t) dy = V.t - bb.t; else if (bb.t < V.t - k) dy = V.t - k - bb.t; else if (bb.b > V.b + k) dy = V.b + k - bb.b;
    if (dx || dy) this._moveGroup(g, dx, dy);
  }

  _clampAll() { for (const g of this.groups.values()) this._clampGroup(g); }

  _moveGroup(g, dx, dy, animate) {
    for (const id of g.ids) { const p = this.pieces[id]; p.x += dx; p.y += dy; }
    if (animate) this.tweens.push({ ids: g.ids.slice(), dx, dy, t0: performance.now(), dur: animate });
  }

  _merge(a, ga, b, gb) {
    // keep the locked or larger group
    let keep = a, kg = ga, drop = b, dg = gb;
    if (gb.locked || (!ga.locked && gb.ids.length > ga.ids.length)) { keep = b; kg = gb; drop = a; dg = ga; }
    for (const id of dg.ids) { this.pieces[id].gid = keep; kg.ids.push(id); }
    this.groups.delete(drop);
    return keep;
  }

  _lockGroup(gid) {
    const g = this.groups.get(gid);
    if (gid === BOARD) return BOARD;
    if (this.groups.has(BOARD)) return this._merge(BOARD, this.groups.get(BOARD), gid, g);
    for (const id of g.ids) this.pieces[id].gid = BOARD;
    this.groups.delete(gid);
    g.locked = true;
    this.groups.set(BOARD, g);
    return BOARD;
  }

  _raise(gid) {
    const ids = new Set(this.groups.get(gid).ids);
    this.z = this.z.filter(id => !ids.has(id)).concat([...ids]);
  }

  _drop(gid) {
    const moved = this.groups.get(gid).ids.slice();
    const tol = Math.max(0.24 * this.S, 16 / (this.bs * this.zoom));
    let event = null;
    let changed = true, guard = 0;
    const turned = this.groups.get(gid).ids.some(id => this.pieces[id].rot);
    while (!turned && changed && guard++ < 50) {
      changed = false;
      const g = this.groups.get(gid);
      outer: for (const id of g.ids) {
        const p = this.pieces[id];
        for (const [dr, dc] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
          const r = p.r + dr, c = p.c + dc;
          if (r < 0 || c < 0 || r >= this.rows || c >= this.cols) continue;
          const n = this.pieces[r * this.cols + c];
          if (n.gid === gid || n.rot) continue;
          const ex = p.x + (n.cx - p.cx), ey = p.y + (n.cy - p.cy);
          if (Math.abs(n.x - ex) < tol && Math.abs(n.y - ey) < tol) {
            const ng = this.groups.get(n.gid);
            if (ng.locked || ng.ids.length > g.ids.length) this._moveGroup(g, n.x - ex, n.y - ey, 140);
            else this._moveGroup(ng, ex - n.x, ey - n.y, 140);
            gid = this._merge(gid, g, n.gid, ng);
            event = this.groups.get(gid).locked ? 'lock' : (event || 'join');
            changed = true;
            break outer;
          }
        }
      }
    }
    const g = this.groups.get(gid);
    if (!g.locked) {
      const p = this.pieces[g.ids[0]];
      if (!turned && Math.abs(p.x - p.cx) < tol && Math.abs(p.y - p.cy) < tol) {
        this._moveGroup(g, p.cx - p.x, p.cy - p.y, 140);
        gid = this._lockGroup(gid);
        event = 'lock';
      } else this._clampGroup(g);
    }
    this._sortZ();
    if (event) {
      this.flashes.push({ ids: moved, t0: performance.now() + 110, lock: event === 'lock' });
      this.hooks.onSnap && this.hooks.onSnap(event);
    }
    this._checkDone();
    this.hooks.onChange && this.hooks.onChange();
  }

  progress() {
    const G = this.groups.size;
    return this.N <= 1 ? 1 : (this.N - G) / (this.N - 1);
  }

  _checkDone() {
    this.hooks.onProgress && this.hooks.onProgress(this.progress());
    if (this.done || this.groups.size !== 1) return;
    const [gid, g] = [...this.groups.entries()][0];
    if (!g.locked) {
      const p = this.pieces[g.ids[0]];
      this._moveGroup(g, p.cx - p.x, p.cy - p.y, 400);
      this._lockGroup(gid);
    }
    this.done = true;
    this.shine = performance.now() + 450;
    setTimeout(() => this.hooks.onComplete && this.hooks.onComplete(), 450);
  }

  /* ---------- tidy ---------- */
  tidy() {
    const loose = [];
    const blocks = [{ l: 0, t: 0, r: this.bw, b: this.bh }];
    for (const g of this.groups.values()) {
      if (g.locked) continue;
      if (g.ids.length === 1) loose.push(this.pieces[g.ids[0]]);
      else { const bb = this._bbox(g); blocks.push({ l: bb.l - this.m, t: bb.t - this.m, r: bb.r + this.m, b: bb.b + this.m }); }
    }
    if (!loose.length) return;
    loose.sort((a, b) => (b.edge - a.edge) || (Math.random() - 0.5));
    const { V, pw, ph, m } = this;
    let spots = [];
    for (const f of [1.5, 1.3, 1.15, 1.0, 0.85, 0.7, 0.55]) {
      spots = [];
      const sx = pw * f, sy = ph * f, gx = m * 0.75;
      for (let y = V.t + gx; y + ph <= V.b - gx * 0.5; y += sy)
        for (let x = V.l + gx; x + pw <= V.r - gx * 0.5; x += sx) {
          const hit = blocks.some(b => x + pw + m * 0.4 > b.l && x - m * 0.4 < b.r && y + ph + m * 0.4 > b.t && y - m * 0.4 < b.b);
          if (!hit) spots.push({ x, y });
        }
      if (spots.length >= loose.length) break;
    }
    if (!spots.length) return;
    loose.forEach((p, i) => {
      const s = spots[i % spots.length], o = Math.floor(i / spots.length) * m * 0.35;
      const g = this.groups.get(p.gid);
      this._moveGroup(g, s.x + o - p.x, s.y + o - p.y, 320);
    });
    this.dirty = true;
    this.hooks.onChange && this.hooks.onChange();
  }

  setGhost(on) { this.ghost = on; this.dirty = true; }

  serialize() {
    return {
      cols: this.cols, rows: this.rows, seed: this.seed,
      rotate: this.rotate,
      pos: this.pieces.map(p => [Math.round(p.x * 10) / 10, Math.round(p.y * 10) / 10, p.gid, p.rot]),
      z: this.z.slice(),
    };
  }

  /* ---------- input ---------- */
  _toBoard(sx, sy, zoom = this.zoom, pan = this.pan) {
    return { x: ((sx - pan.x) / zoom - this.bo.x) / this.bs, y: ((sy - pan.y) / zoom - this.bo.y) / this.bs };
  }

  _local(e) {
    const r = this.canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  _pick(b) {
    const { m, pw, ph } = this;
    for (let i = this.z.length - 1; i >= 0; i--) {
      const p = this.pieces[this.z[i]];
      if (p.gid === BOARD) continue;
      let lx = b.x - p.x, ly = b.y - p.y;
      if (p.rot) [lx, ly] = this._unturn(p, lx, ly);
      if (lx < -m || ly < -m || lx > pw + m || ly > ph + m) continue;
      if (this.hitCtx.isPointInPath(p.path, lx, ly)) return p;
    }
    // forgiving touch: nearest loose piece centre
    let best = null, bd = (0.62 * this.S) ** 2;
    for (let i = this.z.length - 1; i >= 0; i--) {
      const p = this.pieces[this.z[i]];
      if (p.gid === BOARD) continue;
      const d = (b.x - p.x - pw / 2) ** 2 + (b.y - p.y - ph / 2) ** 2;
      if (d < bd) { bd = d; best = p; }
    }
    return best;
  }

  // map a point near a turned piece back into the piece's own (unturned) frame
  _unturn(p, lx, ly) {
    const cx = this.pw / 2, cy = this.ph / 2, a = -p.rot * Math.PI / 2;
    const dx = lx - cx, dy = ly - cy, co = Math.cos(a), si = Math.sin(a);
    return [cx + dx * co - dy * si, cy + dx * si + dy * co];
  }

  turn(p) {
    const from = p.rot;
    p.rot = (p.rot + 1) % 4;
    this.spins = this.spins.filter(s => s.id !== p.id);
    this.spins.push({ id: p.id, from: from * 90, to: (from + 1) * 90, t0: performance.now() });
    this.hooks.onTurn && this.hooks.onTurn();
    this.dirty = true;
  }

  _clampPan() {
    const { W, H, zoom } = this;
    this.pan.x = Math.min(0, Math.max(W - zoom * W, this.pan.x));
    this.pan.y = Math.min(0, Math.max(H - zoom * H, this.pan.y));
  }

  _zoomAt(sx, sy, z, z0 = this.zoom, pan0 = this.pan) {
    const b = this._toBoard(sx, sy, z0, pan0);
    this.zoom = Math.min(4, Math.max(1, z));
    this.pan = { x: sx - this.zoom * (this.bo.x + b.x * this.bs), y: sy - this.zoom * (this.bo.y + b.y * this.bs) };
    this._clampPan();
    this.dirty = true;
    clearTimeout(this._zt);
    this._zt = setTimeout(() => { this._renderSprites(); this.dirty = true; }, 220);
  }

  _endDrag() {
    if (!this.drag) return;
    const gid = this.drag.gid;
    this.drag = null;
    if (this.groups.has(gid)) this._drop(gid);
    this.hooks.onMove && this.hooks.onMove();
    this.dirty = true;
  }

  _bind() {
    const c = this.canvas;
    this._h = {
      down: e => {
        e.preventDefault();
        if (this.done) return;
        c.setPointerCapture(e.pointerId);
        const pt = this._local(e);
        this.ptrs.set(e.pointerId, pt);
        if (this.ptrs.size === 1) {
          const b = this._toBoard(pt.x, pt.y);
          const p = this._pick(b);
          if (p) {
            this.drag = { pid: e.pointerId, gid: p.gid, lx: b.x, ly: b.y, sx: pt.x, sy: pt.y, t: performance.now(), p };
            this._raise(p.gid);
            this.hooks.onGrab && this.hooks.onGrab();
            this.dirty = true;
          } else {
            this.panning = { pid: e.pointerId, x: pt.x, y: pt.y, px: this.pan.x, py: this.pan.y };
          }
        } else if (this.ptrs.size === 2) {
          this._endDrag();
          this.panning = null;
          const [a, b] = [...this.ptrs.values()];
          this.pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2, z: this.zoom, pan: { ...this.pan } };
        }
      },
      move: e => {
        if (!this.ptrs.has(e.pointerId)) return;
        const pt = this._local(e);
        this.ptrs.set(e.pointerId, pt);
        if (this.pinch && this.ptrs.size >= 2) {
          const [a, b] = [...this.ptrs.values()];
          const d = Math.hypot(a.x - b.x, a.y - b.y), mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
          const P = this.pinch;
          const bpt = this._toBoard(P.mx, P.my, P.z, P.pan);
          this.zoom = Math.min(4, Math.max(1, P.z * d / P.d));
          this.pan = { x: mx - this.zoom * (this.bo.x + bpt.x * this.bs), y: my - this.zoom * (this.bo.y + bpt.y * this.bs) };
          this._clampPan();
          this.dirty = true;
        } else if (this.drag && this.drag.pid === e.pointerId) {
          const b = this._toBoard(pt.x, pt.y);
          const g = this.groups.get(this.drag.gid);
          const bb = this._bbox(g), V = this.V, k = this.S * 0.3;
          let dx = b.x - this.drag.lx, dy = b.y - this.drag.ly;
          dx = Math.max(V.l - k - bb.l, Math.min(V.r + k - bb.r, dx));
          dy = Math.max(V.t - k - bb.t, Math.min(V.b + k - bb.b, dy));
          this._moveGroup(g, dx, dy);
          this.drag.lx += dx; this.drag.ly += dy;
          this.dirty = true;
        } else if (this.panning && this.panning.pid === e.pointerId && this.zoom > 1) {
          this.pan = { x: this.panning.px + pt.x - this.panning.x, y: this.panning.py + pt.y - this.panning.y };
          this._clampPan();
          this.dirty = true;
        }
      },
      up: e => {
        if (!this.ptrs.has(e.pointerId)) return;
        this.ptrs.delete(e.pointerId);
        if (this.drag && this.drag.pid === e.pointerId) {
          const D = this.drag, pt = this._local(e), g = this.groups.get(D.gid);
          const tap = Math.hypot(pt.x - D.sx, pt.y - D.sy) < 8 && performance.now() - D.t < 400;
          if (tap && this.rotate && g && g.ids.length === 1) this.turn(D.p);
          this._endDrag();
        }
        if (this.panning && this.panning.pid === e.pointerId) {
          const pt = this._local(e);
          const tap = Math.hypot(pt.x - this.panning.x, pt.y - this.panning.y) < 6;
          const now = performance.now();
          if (tap && this._lastTap && now - this._lastTap < 320) { this._zoomAt(pt.x, pt.y, this.zoom > 1.05 ? 1 : 2.2); this._lastTap = 0; }
          else if (tap) this._lastTap = now;
          this.panning = null;
        }
        if (this.pinch && this.ptrs.size < 2) {
          this.pinch = null;
          clearTimeout(this._zt);
          this._zt = setTimeout(() => { this._renderSprites(); this.dirty = true; }, 120);
        }
      },
      wheel: e => {
        e.preventDefault();
        const pt = this._local(e);
        this._zoomAt(pt.x, pt.y, this.zoom * Math.exp(-e.deltaY * 0.0018));
      },
    };
    c.addEventListener('pointerdown', this._h.down);
    c.addEventListener('pointermove', this._h.move);
    c.addEventListener('pointerup', this._h.up);
    c.addEventListener('pointercancel', this._h.up);
    c.addEventListener('wheel', this._h.wheel, { passive: false });
    const loop = () => { this._raf = requestAnimationFrame(loop); this._frame(); };
    this._raf = requestAnimationFrame(loop);
  }

  /* ---------- draw ---------- */
  _frame() {
    const now = performance.now();
    if (!this.dirty && !this.tweens.length && !this.flashes.length && !this.spins.length && !this.shine) return;
    this.dirty = false;
    const ofs = new Map();
    this.tweens = this.tweens.filter(t => {
      const k = Math.min(1, (now - t.t0) / t.dur);
      const f = 1 - ease(k);
      for (const id of t.ids) {
        const o = ofs.get(id) || { x: 0, y: 0 };
        o.x -= t.dx * f; o.y -= t.dy * f;
        ofs.set(id, o);
      }
      return k < 1;
    });
    if (this.tweens.length) this.dirty = true;
    const ang = new Map();
    this.spins = this.spins.filter(s => {
      const k = Math.min(1, (now - s.t0) / 180);
      ang.set(s.id, s.from + (s.to - s.from) * ease(k));
      return k < 1;
    });

    const ctx = this.ctx, d = this.dpr;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    const k = this.bs * this.zoom * d, k0 = k;
    const X0 = (this.pan.x + this.zoom * this.bo.x) * d, Y0 = (this.pan.y + this.zoom * this.bo.y) * d;
    ctx.setTransform(k, 0, 0, k, X0, Y0);

    // board
    const px = 1 / (this.bs * this.zoom);
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(-4 * px, -4 * px, this.bw + 8 * px, this.bh + 8 * px, 10 * px); else ctx.rect(0, 0, this.bw, this.bh);
    const bg = ctx.createRadialGradient(this.bw / 2, this.bh / 2, 0, this.bw / 2, this.bh / 2, Math.hypot(this.bw, this.bh) / 2);
    bg.addColorStop(0, 'rgba(0,0,0,.22)'); bg.addColorStop(1, 'rgba(0,0,0,.42)');
    ctx.fillStyle = bg;
    ctx.save(); ctx.shadowColor = 'rgba(0,0,0,.35)'; ctx.shadowBlur = 18 * d; ctx.fill(); ctx.restore();
    ctx.lineWidth = 1.5 * px; ctx.strokeStyle = 'rgba(255,255,255,.2)'; ctx.stroke();
    if (this.ghost) { ctx.globalAlpha = 0.25; ctx.drawImage(this.img, 0, 0, this.bw, this.bh); ctx.globalAlpha = 1; }

    const { m, pw, ph } = this;
    const dragIds = this.drag ? new Set(this.groups.get(this.drag.gid)?.ids || []) : null;
    for (const id of this.z) {
      const p = this.pieces[id];
      const o = ofs.get(id);
      const x = p.x + (o ? o.x : 0), y = p.y + (o ? o.y : 0);
      const a = ang.has(id) ? ang.get(id) : p.rot * 90;
      if (a % 360) {
        ctx.save();
        ctx.translate(x + pw / 2, y + ph / 2); ctx.rotate(a * Math.PI / 180);
        ctx.drawImage(p.sprite, -pw / 2 - m, -ph / 2 - m, pw + 2 * m, ph + 2 * m);
        ctx.restore();
      } else if (dragIds && dragIds.has(id)) {
        ctx.save();
        ctx.shadowColor = 'rgba(0,0,0,.35)'; ctx.shadowBlur = 16 * d; ctx.shadowOffsetY = 8 * d;
        ctx.drawImage(p.sprite, x - m, y - m - 3 * px, pw + 2 * m, ph + 2 * m);
        ctx.restore();
      } else ctx.drawImage(p.sprite, x - m, y - m, pw + 2 * m, ph + 2 * m);
    }

    // snap glow
    this.flashes = this.flashes.filter(f => {
      const k = (now - f.t0) / 420;
      if (k >= 1) return false;
      if (k < 0) return true;
      ctx.save();
      ctx.globalAlpha = 0.85 * (1 - k);
      ctx.strokeStyle = f.lock ? '#ffe9a8' : '#ffffff';
      ctx.lineWidth = (2 + 3 * (1 - k)) * px;
      ctx.lineJoin = 'round';
      for (const id of f.ids) {
        const p = this.pieces[id], o = ofs.get(id);
        ctx.setTransform(k0, 0, 0, k0, X0 + (p.x + (o ? o.x : 0)) * k0, Y0 + (p.y + (o ? o.y : 0)) * k0);
        ctx.stroke(p.path);
      }
      ctx.restore();
      return true;
    });
    if (this.flashes.length || this.spins.length) this.dirty = true;

    // finishing shine: a soft band of light sweeps across the solved picture
    if (this.shine) {
      const k = (now - this.shine) / 1100;
      if (k >= 1) this.shine = 0;
      else {
        this.dirty = true;
        if (k > 0) {
          const { bw, bh } = this, w = (bw + bh) * 0.25, x = -w + (bw + bh + 2 * w) * ease(k);
          ctx.save();
          ctx.setTransform(k0, 0, 0, k0, X0, Y0);
          ctx.beginPath(); ctx.rect(0, 0, bw, bh); ctx.clip();
          const gr = ctx.createLinearGradient(x - w, 0, x - w / 2, w / 2);
          gr.addColorStop(0, 'rgba(255,255,255,0)'); gr.addColorStop(0.5, 'rgba(255,248,220,.45)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
          ctx.globalCompositeOperation = 'lighter';
          ctx.fillStyle = gr;
          ctx.beginPath(); ctx.moveTo(x - w, 0); ctx.lineTo(x, 0); ctx.lineTo(x - bh, bh); ctx.lineTo(x - w - bh, bh); ctx.fill();
          ctx.restore();
        }
      }
    }
  }

  destroy() {
    cancelAnimationFrame(this._raf);
    this._ro.disconnect();
    const c = this.canvas;
    c.removeEventListener('pointerdown', this._h.down);
    c.removeEventListener('pointermove', this._h.move);
    c.removeEventListener('pointerup', this._h.up);
    c.removeEventListener('pointercancel', this._h.up);
    c.removeEventListener('wheel', this._h.wheel);
    for (const p of this.pieces) { if (p.sprite) { p.sprite.width = p.sprite.height = 0; } }
  }
}
