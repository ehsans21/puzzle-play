import { Puzzle, gridFor } from './puzzle.js';
import { BUILTIN } from './catalog.js';
import * as store from './store.js';

const $ = s => document.querySelector(s);
const LEVELS = [
  { n: 12, label: 'Easy' }, { n: 24, label: 'Relaxed' }, { n: 48, label: 'Medium' },
  { n: 96, label: 'Hard' }, { n: 150, label: 'Expert' },
];

/* ---------- persistence ---------- */
const ls = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
  del(k) { try { localStorage.removeItem(k); } catch {} },
};
const settings = Object.assign({ sound: true, ghost: false, level: 24, rotate: false }, ls.get('pp.settings', {}));
const saveSettings = () => ls.set('pp.settings', settings);
const bests = ls.get('pp.best', {});
const saveKey = id => 'pp.save.' + id;
const stats = Object.assign({ solved: 0, pieces: 0, time: 0 }, ls.get('pp.stats', {}));

const fmt = ms => {
  const s = Math.floor(ms / 1000), h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
};

/* ---------- daily puzzle & streak ---------- */
const DAILY_N = 48;
const dayStr = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const dayNum = s => Math.round(Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10)) / 864e5);
const hash = s => { let h = 2166136261; for (const ch of s) h = Math.imul(h ^ ch.charCodeAt(0), 16777619); return h >>> 0; };
function dailyPick(today = dayStr()) {
  const pic = BUILTIN[(dayNum(today) * 7) % BUILTIN.length];
  return { ...pic, id: 'daily-' + today, name: pic.name, daily: today };
}
const streak = () => {
  const s = ls.get('pp.streak', { last: '', count: 0, best: 0 });
  const gap = s.last ? dayNum(dayStr()) - dayNum(s.last) : 99;
  return { ...s, live: gap <= 1 ? s.count : 0, doneToday: gap === 0 };
};
function recordDaily(day) {
  const s = ls.get('pp.streak', { last: '', count: 0, best: 0 });
  if (s.last === day) return s.count;
  const gap = s.last ? dayNum(day) - dayNum(s.last) : 99;
  s.count = gap === 1 ? s.count + 1 : 1;
  s.last = day; s.best = Math.max(s.best || 0, s.count);
  ls.set('pp.streak', s);
  return s.count;
}
// forget unfinished daily puzzles from earlier days
try { for (const k of Object.keys(localStorage)) if (k.startsWith('pp.save.daily-') && k !== 'pp.save.daily-' + dayStr()) localStorage.removeItem(k); } catch {}

/* ---------- sound & haptics ---------- */
let ac = null;
const audio = () => (ac = ac || new (window.AudioContext || window.webkitAudioContext)());
function tone(freq, to, at = 0, dur = 0.12, vol = 0.22, type = 'triangle') {
  if (!settings.sound) return;
  try {
    const a = audio(), t = a.currentTime + at, o = a.createOscillator(), g = a.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    o.frequency.exponentialRampToValueAtTime(to, t + dur * 0.5);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(a.destination);
    o.start(t); o.stop(t + dur + 0.02);
  } catch {}
}
// short filtered-noise tap: sounds like a cardboard piece clicking into place
function click(freq = 1800, vol = 0.5, at = 0) {
  if (!settings.sound) return;
  try {
    const a = audio(), t = a.currentTime + at, len = Math.round(a.sampleRate * 0.04);
    const buf = a.createBuffer(1, len, a.sampleRate), d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 4);
    const src = a.createBufferSource(), f = a.createBiquadFilter(), g = a.createGain();
    src.buffer = buf; f.type = 'bandpass'; f.frequency.value = freq; f.Q.value = 1.2; g.gain.value = vol;
    src.connect(f).connect(g).connect(a.destination);
    src.start(t);
  } catch {}
}
const sfx = {
  pick: () => click(2600, 0.18),
  turn: () => click(3200, 0.22),
  join: () => { click(1500, 0.6); tone(520, 700, 0.01, 0.1, 0.08); },
  lock: () => { click(1200, 0.7); tone(660, 990, 0.02, 0.12, 0.12); tone(990, 1320, 0.08, 0.14, 0.1); },
  win: () => [523, 659, 784, 1047, 1319].forEach((f, i) => tone(f, f * 1.01, i * 0.11, 0.35, 0.2)),
};
const buzz = ms => { try { navigator.vibrate && navigator.vibrate(ms); } catch {} };

/* ---------- toast ---------- */
let toastT;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg; t.classList.add('show');
  clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), 2200);
}

/* ---------- modals ---------- */
const openModal = id => { $(id).hidden = false; };
const closeModal = id => { $(id).hidden = true; };
document.querySelectorAll('.modal').forEach(m => m.addEventListener('click', e => {
  if (e.target === m || e.target.closest('[data-close]')) m.hidden = true;
}));

function ask(msg, yes = 'OK') {
  $('#askMsg').textContent = msg; $('#askYes').textContent = yes;
  openModal('#ask');
  return new Promise(res => {
    const done = v => { closeModal('#ask'); $('#askYes').onclick = $('#askNo').onclick = null; res(v); };
    $('#askYes').onclick = () => done(true);
    $('#askNo').onclick = () => done(false);
  });
}

/* ---------- images ---------- */
let images = [];
const urls = [];
async function loadImages() {
  urls.forEach(u => URL.revokeObjectURL(u)); urls.length = 0;
  const mine = (await store.listImages()).sort((a, b) => b.created - a.created).map(r => {
    const src = URL.createObjectURL(r.blob), thumb = URL.createObjectURL(r.thumb);
    urls.push(src, thumb);
    return { id: r.id, name: r.name, src, thumb, custom: true };
  });
  images = [...mine, ...BUILTIN];
}

function loadImg(src) {
  return new Promise((res, rej) => {
    const i = new Image();
    i.onload = () => res(i); i.onerror = rej; i.src = src;
  });
}

function toBlob(img, max, q) {
  const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
  const c = document.createElement('canvas');
  c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return new Promise(r => c.toBlob(r, 'image/jpeg', q));
}

async function addPhoto(file) {
  if (!file) return;
  toast('Adding picture…');
  const url = URL.createObjectURL(file);
  try {
    const img = await loadImg(url);
    const [blob, thumb] = await Promise.all([toBlob(img, 2048, 0.88), toBlob(img, 640, 0.8)]);
    const count = images.filter(i => i.custom).length + 1;
    const rec = { id: 'u' + Date.now().toString(36), name: `My picture ${count}`, blob, thumb, created: Date.now() };
    await store.addImage(rec);
    await loadImages();
    renderGallery();
    toast('Picture added');
    openSetup(images.find(i => i.id === rec.id));
  } catch {
    toast('Could not open that picture');
  } finally { URL.revokeObjectURL(url); }
}

/* ---------- home ---------- */
function renderDaily() {
  if (!$('#daily')) return;
  const box = $('#daily'), d = dailyPick(), st = streak(), save = ls.get(saveKey(d.id));
  const date = new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
  box.innerHTML = `
    <img alt="" src="${d.thumb}">
    <div class="daily-txt">
      <small>Today's puzzle · ${date}</small>
      <b></b>
      <span>${DAILY_N} pieces${st.live ? ` · 🔥 ${st.live}-day streak` : ''}</span>
    </div>
    <span class="daily-go ${st.doneToday ? 'done' : ''}">${st.doneToday ? '✓ Done' : save ? 'Continue' : 'Play'}</span>`;
  box.querySelector('b').textContent = d.name;
  box.onclick = () => {
    const sv = ls.get(saveKey(d.id));
    startGame(d, DAILY_N, sv, true, { seed: hash(d.daily), rotate: false });
  };
}

function renderGallery() {
  renderDaily();
  const g = $('#gallery');
  g.innerHTML = '';
  const add = document.createElement('button');
  add.className = 'card add';
  add.innerHTML = `<span class="plus"><svg><use href="#i-plus"/></svg></span><b>Add your picture</b><small>From photos or camera</small>`;
  add.onclick = () => $('#fileInput').click();
  g.appendChild(add);

  for (const im of images) {
    const save = ls.get(saveKey(im.id));
    const bestEntries = Object.entries(bests).filter(([k]) => k.startsWith(im.id + ':'));
    const card = document.createElement('div');
    card.className = 'card';
    card.setAttribute('role', 'button');
    card.tabIndex = 0;
    card.innerHTML = `
      <img class="thumb" alt="" loading="lazy" src="${im.thumb}">
      ${im.custom ? '<span class="mine">Mine</span><button class="del" aria-label="Delete picture"><svg><use href="#i-trash"/></svg></button>' : ''}
      <div class="info">
        <div class="name"></div>
        <div class="chips">
          ${save ? `<span class="chip go">▶ ${save.n} pcs · ${Math.round((save.pct || 0) * 100)}%</span>` : ''}
          ${bestEntries.length ? `<span class="chip best">★ ${bestEntries.length} solved</span>` : ''}
          ${!save && !bestEntries.length ? '<span class="chip">New</span>' : ''}
        </div>
      </div>`;
    card.querySelector('.name').textContent = im.name;
    card.onclick = e => {
      if (e.target.closest('.del')) return removePhoto(im);
      openSetup(im);
    };
    card.onkeydown = e => { if (e.key === 'Enter') openSetup(im); };
    g.appendChild(card);
  }
}

async function removePhoto(im) {
  if (!(await ask(`Delete "${im.name}"?`, 'Delete'))) return;
  await store.deleteImage(im.id);
  ls.del(saveKey(im.id));
  for (const k of Object.keys(bests)) if (k.startsWith(im.id + ':')) delete bests[k];
  ls.set('pp.best', bests);
  await loadImages();
  renderGallery();
  toast('Picture deleted');
}

/* ---------- records ---------- */
function openRecords() {
  const st = streak();
  const tiles = [
    [Math.max(stats.solved, Object.keys(bests).length), 'Puzzles solved'],
    [stats.pieces.toLocaleString(), 'Pieces placed'],
    [stats.time >= 36e5 ? Math.floor(stats.time / 36e5) + 'h ' + Math.floor(stats.time / 6e4) % 60 + 'm' : Math.floor(stats.time / 6e4) + 'm', 'Time puzzling'],
    ['🔥 ' + st.live, 'Daily streak'],
    [st.best || 0, 'Best streak'],
    [Object.keys(bests).filter(k => k.endsWith(':r')).length, 'Turned solves'],
  ];
  $('#recStats').innerHTML = tiles.map(([v, l]) => `<div><b>${v}</b><span>${l}</span></div>`).join('');
  const list = $('#recList');
  list.innerHTML = '';
  const rows = Object.entries(bests).map(([k, ms]) => {
    const [id, n, r] = k.split(':');
    return { im: images.find(i => i.id === id), n: +n, r: !!r, ms };
  }).filter(x => x.im).sort((a, b) => a.im.name.localeCompare(b.im.name) || a.n - b.n);
  if (!rows.length) list.innerHTML = '<p class="rec-empty">Solve a puzzle and your best time shows up here.</p>';
  for (const x of rows) {
    const b = document.createElement('button');
    b.className = 'rec-row';
    b.innerHTML = `<img alt="" src="${x.im.thumb}"><span class="rec-name"><b></b><small>${x.n} pieces${x.r ? ' · turned' : ''}</small></span><span class="rec-time">${fmt(x.ms)}</span>`;
    b.querySelector('b').textContent = x.im.name;
    b.onclick = () => { closeModal('#records'); settings.rotate = x.r; saveSettings(); openSetup(x.im, x.n); };
    list.appendChild(b);
  }
  openModal('#records');
}
$('#recordsBtn') && ($('#recordsBtn').onclick = openRecords);

/* ---------- setup sheet ---------- */
let chosen = null, chosenN = settings.level;
async function openSetup(im, keepN) {
  chosen = im;
  const save = ls.get(saveKey(im.id));
  chosenN = keepN ?? (save ? save.n : settings.level);
  $('#setupImg').src = im.thumb;
  $('#setupName').textContent = im.name;
  const img = await loadImg(im.thumb).catch(() => null);
  if (chosen !== im) return;   // user picked another picture meanwhile
  const aspect = img && img.naturalHeight > img.naturalWidth ? 3 / 4 : 4 / 3;
  $('#setupImg').classList.toggle('tall', aspect < 1);
  const lv = $('#levels');
  lv.innerHTML = '';
  for (const L of LEVELS) {
    const { cols, rows } = gridFor(L.n, aspect);
    const b = document.createElement('button');
    b.className = 'level' + (L.n === chosenN ? ' sel' : '');
    const best = bests[bestKey(im.id, L.n, settings.rotate && canTurn(L.n))];
    b.innerHTML = `<b>${cols * rows}</b><span>${best ? '★ ' + fmt(best) : L.label}</span>`;
    b.onclick = () => {
      chosenN = L.n;
      lv.querySelectorAll('.level').forEach(x => x.classList.toggle('sel', x === b));
      updateResume();
      $('#rotateRow').hidden = !canTurn(chosenN);
    };
    lv.appendChild(b);
  }
  const updateResume = () => {
    const s = ls.get(saveKey(im.id));
    const show = s && s.n === chosenN;
    $('#resumeBtn').hidden = !show;
    if (show) $('#resumeBtn').textContent = `Continue (${Math.round((s.pct || 0) * 100)}%)`;
    $('#startBtn').textContent = show ? 'New game' : 'Start puzzle';
  };
  updateResume();
  $('#rotateRow').hidden = !canTurn(chosenN);
  const rt = $('#rotateTgl');
  rt.checked = settings.rotate;
  rt.onchange = () => { settings.rotate = rt.checked; saveSettings(); openSetup(im, chosenN); };
  openModal('#setup');
}
const canTurn = n => n >= 96;   // turned pieces only on Hard and Expert
const bestKey = (id, n, rot) => `${id}:${n}` + (rot ? ':r' : '');

$('#startBtn').onclick = async () => {
  settings.level = chosenN; saveSettings();
  const s = ls.get(saveKey(chosen.id));
  if (s && s.n === chosenN && !(await ask('Start over? Your current progress will be lost.', 'Start over'))) return;
  closeModal('#setup');
  startGame(chosen, chosenN, null, true, { rotate: settings.rotate && canTurn(chosenN) });
};
$('#resumeBtn').onclick = () => {
  closeModal('#setup');
  startGame(chosen, chosenN, ls.get(saveKey(chosen.id)));
};

/* ---------- game ---------- */
let game = null;   // { im, n, puzzle, elapsed, startedAt, moves }
let tick = null, wakeLock = null, pushed = false;
const goBack = () => { if (pushed) history.back(); else exitGame(); };

function elapsed() { return game ? game.elapsed + (game.startedAt ? performance.now() - game.startedAt : 0) : 0; }
function pauseClock() { if (game && game.startedAt) { game.elapsed += performance.now() - game.startedAt; game.startedAt = 0; } }
function runClock() { if (game && !game.paused && !game.startedAt && !game.puzzle.done) game.startedAt = performance.now(); }

function persist() {
  if (!game || game.puzzle.done) return;
  ls.set(saveKey(game.im.id), {
    n: game.n, elapsed: Math.round(elapsed()), moves: game.moves,
    pct: game.puzzle.progress(), state: game.puzzle.serialize(), at: Date.now(),
  });
}
let persistT;
const persistSoon = () => { clearTimeout(persistT); persistT = setTimeout(persist, 400); };

async function startGame(im, n, save, push = true, opts = {}) {
  showScreen('game');
  const stage = $('#stage');
  stage.insertAdjacentHTML('beforeend', '<div class="loading" id="loading">Cutting pieces…</div>');
  if (push) { pushed = false; try { history.pushState({ game: true }, ''); pushed = true; } catch {} }
  const token = startGame.token = (startGame.token || 0) + 1;
  let img;
  try { img = await loadImg(im.src); if (img.decode) await img.decode().catch(() => {}); }
  catch { $('#loading')?.remove(); toast('Could not load picture'); exitGame(); return; }
  $('#loading')?.remove();
  if (token !== startGame.token || !$('#game').classList.contains('active')) return;

  // Every picture becomes 4:3 (landscape) or 3:4 (portrait) so the board keeps one size per orientation.
  const pic = fitShape(img);
  const grid = save?.state ? { cols: save.state.cols, rows: save.state.rows, seed: save.state.seed }
    : { ...gridFor(n, pic.width / pic.height), seed: opts.seed ?? ((Math.random() * 2 ** 31) | 0) };
  grid.rotate = save?.state ? !!save.state.rotate : !!opts.rotate;

  if (game) game.puzzle.destroy();
  $('#paused').hidden = true;
  game = { im, pic, n, opts: { ...opts, rotate: grid.rotate }, rotate: grid.rotate, elapsed: save?.elapsed || 0, startedAt: 0, moves: save?.moves || 0, puzzle: null };
  game.puzzle = new Puzzle($('#board'), pic, grid, save?.state, {
    onGrab: () => { runClock(); sfx.pick(); buzz(4); },
    onTurn: () => { sfx.turn(); buzz(6); },
    onMove: () => { game.moves++; },
    onSnap: t => { t === 'lock' ? sfx.lock() : sfx.join(); buzz(t === 'lock' ? 18 : 10); },
    onProgress: p => setProgress(p),
    onChange: persistSoon,
    onComplete: win,
  });
  game.puzzle.setGhost(settings.ghost);
  lastPct = -1;
  setProgress(game.puzzle.progress());
  runClock();
  clearInterval(tick);
  tick = setInterval(() => { $('#timer').textContent = fmt(elapsed()); }, 250);
  $('#timer').textContent = fmt(elapsed());
  syncTools();
  requestWake();
  if (!save) toast(grid.rotate ? 'Tap a piece to turn it · drag to place' : 'Drag pieces onto the board · pinch to zoom');
  else persist();
}

function fitShape(img) {
  const w = img.naturalWidth, h = img.naturalHeight, target = w >= h ? 4 / 3 : 3 / 4;
  let cw = w, ch = h;
  if (w / h > target) cw = Math.round(h * target); else ch = Math.round(w / target);
  const c = document.createElement('canvas');
  c.width = cw; c.height = ch;
  c.getContext('2d').drawImage(img, (w - cw) / 2, (h - ch) / 2, cw, ch, 0, 0, cw, ch);
  return c;
}

let lastPct = -1;
function setProgress(p) {
  const v = Math.round(p * 100), el = $('#pct');
  if (lastPct >= 0 && v > lastPct) { el.classList.add('bump'); setTimeout(() => el.classList.remove('bump'), 200); }
  lastPct = v;
  el.textContent = v + '%';
  $('#progressBar').style.width = (p * 100) + '%';
}

function exitGame() {
  if (game) { pauseClock(); persist(); game.puzzle.destroy(); game = null; }
  $('#paused').hidden = true;
  clearInterval(tick);
  releaseWake();
  closeModal('#win'); closeModal('#preview');
  showScreen('home');
  renderGallery();
}

function win() {
  pauseClock();
  const t = elapsed();
  const daily = game.im.daily;
  const key = bestKey(game.im.id, game.n, game.rotate);
  const prev = daily ? null : bests[key];
  const record = !daily && (!prev || t < prev);
  if (record) { bests[key] = Math.round(t); ls.set('pp.best', bests); }
  stats.solved++; stats.pieces += game.puzzle.N; stats.time += Math.round(t); ls.set('pp.stats', stats);
  ls.del(saveKey(game.im.id));
  clearInterval(tick);
  $('#timer').textContent = fmt(t);
  $('#winTime').textContent = fmt(t);
  $('#winMoves').textContent = game.moves;
  $('#winPieces').textContent = game.puzzle.N;
  if (daily) {
    const n = recordDaily(daily);
    $('#winBest').textContent = `🔥 ${n}-day streak! New puzzle tomorrow.`;
  } else $('#winBest').textContent = record ? (prev ? '★ New best time!' : '★ First solve!') : `Best: ${fmt(prev)}`;
  sfx.win(); buzz([30, 60, 30]);
  confetti();
  const g = game;
  setTimeout(() => { if (game === g) openModal('#win'); }, 700);
}

$('#againBtn').onclick = () => { closeModal('#win'); const { im, n, opts } = game; startGame(im, n, null, false, opts); };
$('#homeBtn').onclick = goBack;
$('#backBtn').onclick = goBack;
window.addEventListener('popstate', () => {
  if (!game) return;
  const open = ['#preview'].find(id => !$(id).hidden);
  if (open) { closeModal(open); try { history.pushState({ game: true }, ''); } catch {} return; }
  exitGame();
});

/* pause */
function setPaused(on) {
  if (!game || game.puzzle.done) return;
  game.paused = on;
  if (on) { pauseClock(); persist(); $('#pausedTime').textContent = fmt(elapsed()); }
  else runClock();
  $('#paused').hidden = !on;
}
$('#pauseBtn').onclick = () => setPaused(!game?.paused);
$('#resumePlay').onclick = () => setPaused(false);

/* tools */
function syncTools() {
  $('#ghostBtn').classList.toggle('on', settings.ghost);
  $('#soundBtn').classList.toggle('on', settings.sound);
  $('#soundBtn use').setAttribute('href', settings.sound ? '#i-sound' : '#i-mute');
}
$('#ghostBtn').onclick = () => { settings.ghost = !settings.ghost; saveSettings(); game?.puzzle.setGhost(settings.ghost); syncTools(); };
$('#soundBtn').onclick = () => { settings.sound = !settings.sound; saveSettings(); syncTools(); if (settings.sound) sfx.join(); };
$('#tidyBtn').onclick = () => { game?.puzzle.tidy(); };
$('#previewBtn').onclick = () => { if (!game) return; $('#previewImg').src = game.preview || (game.preview = game.pic.toDataURL('image/jpeg', 0.88)); openModal('#preview'); };
const canFull = document.documentElement.requestFullscreen || document.documentElement.webkitRequestFullscreen;
if (!canFull || matchMedia('(display-mode: standalone)').matches) $('#fullBtn').hidden = true;
$('#fullBtn').onclick = () => {
  const d = document, el = d.documentElement;
  if (d.fullscreenElement || d.webkitFullscreenElement) (d.exitFullscreen || d.webkitExitFullscreen).call(d);
  else (el.requestFullscreen || el.webkitRequestFullscreen).call(el).catch?.(() => {});
};

function showScreen(name) {
  document.querySelectorAll('.screen').forEach(s => s.classList.toggle('active', s.id === name));
}

/* keep screen awake while puzzling */
async function requestWake() { try { wakeLock = await navigator.wakeLock?.request('screen'); } catch {} }
function releaseWake() { try { wakeLock?.release(); } catch {} wakeLock = null; }
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { pauseClock(); persist(); }
  else if (game) { runClock(); requestWake(); }
  else renderDaily();   // the day may have changed while the app was in the background
});
window.addEventListener('pagehide', persist);

/* ---------- confetti ---------- */
function confetti() {
  const c = $('#confetti'), ctx = c.getContext('2d'), d = Math.min(devicePixelRatio || 1, 2);
  c.width = innerWidth * d; c.height = innerHeight * d;
  const cols = ['#f5b53d', '#ff8a3d', '#7bd88f', '#5ec8ff', '#ff6fa8', '#fff3c4'];
  const P = Array.from({ length: 160 }, () => ({
    x: innerWidth / 2 + (Math.random() - 0.5) * 120, y: innerHeight * 0.45,
    vx: (Math.random() - 0.5) * 16, vy: -Math.random() * 16 - 6,
    r: Math.random() * Math.PI, vr: (Math.random() - 0.5) * 0.4,
    w: 6 + Math.random() * 8, h: 4 + Math.random() * 6, c: cols[(Math.random() * cols.length) | 0],
  }));
  const t0 = performance.now();
  (function step(now) {
    ctx.setTransform(d, 0, 0, d, 0, 0);
    ctx.clearRect(0, 0, innerWidth, innerHeight);
    for (const p of P) {
      p.vy += 0.42; p.vx *= 0.99; p.x += p.vx; p.y += p.vy; p.r += p.vr;
      ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.r); ctx.fillStyle = p.c;
      ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h * Math.abs(Math.cos(p.r * 2))); ctx.restore();
    }
    if (now - t0 < 4000) requestAnimationFrame(step); else ctx.clearRect(0, 0, innerWidth, innerHeight);
  })(t0);
}

/* ---------- install ---------- */
let deferred = null;
const installed = ['standalone', 'fullscreen', 'minimal-ui'].some(m => matchMedia(`(display-mode: ${m})`).matches) || navigator.standalone === true || document.referrer.startsWith('android-app://');
const framed = (() => { try { return window.self !== window.top; } catch { return true; } })();
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); if (framed || installed) return; deferred = e; $('#installBtn').hidden = false; });
$('#installBtn').onclick = async () => {
  if (!deferred) return;
  deferred.prompt();
  await deferred.userChoice.catch(() => {});
  deferred = null; $('#installBtn').hidden = true;
};
window.addEventListener('appinstalled', () => { $('#installBtn').hidden = true; toast('Installed! Find Puzzle Play on your home screen'); });
const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const standalone = installed;
if (!framed && isIOS && !standalone && !ls.get('pp.iosHint')) $('#iosHint').hidden = false;
document.querySelector('[data-close-hint]').onclick = () => { $('#iosHint').hidden = true; ls.set('pp.iosHint', 1); };

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

/* ---------- boot ---------- */
window.__pp = () => game;
$('#fileInput').onchange = e => { addPhoto(e.target.files[0]); e.target.value = ''; };
await loadImages();
renderGallery();
