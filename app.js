/* ===========================================================
   年会抽奖 · 数字抽奖版（前后端分离）
   前端：本文件负责交互与渲染
   后端：Python Flask  ->  http://127.0.0.1:8001
   数据库：本地 SQLite  lottery.db（winner_list / lottery_state）
   =========================================================== */

const $ = (id) => document.getElementById(id);
const API_BASE = new URLSearchParams(location.search).get('api') || '';
const HAMMER_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="36" height="36" viewBox="0 0 36 36"><g transform="rotate(45 18 18)"><rect x="16" y="14" width="4" height="19" rx="2" fill="#9a6330" stroke="#5e3413" stroke-width="1"/><rect x="8" y="5" width="20" height="10" rx="2.5" fill="#f2d075" stroke="#8a6418" stroke-width="1.5"/><rect x="9" y="6" width="4" height="8" rx="1.5" fill="#fff3c4" opacity=".7"/></g></svg>`;
document.body.style.setProperty(
  '--hammer-cursor',
  `url("data:image/svg+xml,${encodeURIComponent(HAMMER_SVG)}") 24 12`
);

const AWARD_COLOR_CLASSES = ['wa-red', 'wa-gold', 'wa-teal', 'wa-blue', 'wa-purple'];

const state = {
  total: 500,
  won: 0,
  winners: [],
  awards: [],
  current: '',
  round: null,
  roundNo: 0,
};

let toastTimer = null;
let revealTimer = null;
let confirmResolver = null;

/* ---------- 工具 ---------- */
function pad(n) { return String(n == null ? '' : n).padStart(3, '0'); }
function fmtTicket(n) { return pad(n); }
function escapeHtml(str) {
  return String(str == null ? '' : str).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}
function fmtTime(ts) {
  const d = new Date(ts), p = (n) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
function toast(msg) {
  const el = $('toast');
  el.textContent = msg; el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 3000);
}
function getAward(name) { return state.awards.find((a) => a.name === name) || null; }
function awardProgress(name) { return state.winners.filter((w) => w.award === name).length; }
function currentAwardDone() {
  const a = getAward(state.current);
  return !!a && awardProgress(a.name) >= (Number(a.count) || 1);
}

/* ---------- API ---------- */
async function api(path, options = {}) {
  const opts = { ...options, headers: { 'Content-Type': 'application/json', ...(options.headers || {}) } };
  let res;
  try {
    res = await fetch(`${API_BASE}${path}`, opts);
  } catch (e) {
    throw new Error(`无法连接后端（${API_BASE}），请先启动 Python 服务`);
  }
  let data;
  try { data = await res.json(); } catch (e) { throw new Error('后端返回格式错误'); }
  if (!data.ok) throw new Error(data.error || '请求失败');
  return data;
}
const post = (path, body) => api(path, { method: 'POST', body: JSON.stringify(body || {}) });

async function loadState(deferResults = false) {
  const [s, win] = await Promise.all([api('/api/state'), api('/api/winners')]);
  state.total = Number(s.total) || 500;
  state.won = Number(s.won) || 0;
  state.round = s.round && s.round.tickets && s.round.tickets.length ? s.round : null;
  state.roundNo = Number(s.roundNo || (s.round && s.round.roundNo) || 0);
  state.awards = s.awards || [];
  state.current = (s.currentAward && s.currentAward.name) || '';
  state.winners = win.winners || [];
  updateButtons();
  // 单蛋砸开后先弹中奖大字，结果统计与幸运号码列表等弹窗关闭再刷新
  if (deferResults) { resultsDeferred = true; return; }
  resultsDeferred = false;
  renderTicketBar();
  renderAwardBar();
  renderPrizeShowcase();
  renderWinners();
}
let resultsDeferred = false;
let pendingRevealTicket = null;
function flushResults() {
  if (!resultsDeferred) return;
  resultsDeferred = false;
  renderTicketBar();
  renderAwardBar();
  renderPrizeShowcase();
  renderWinners(pendingRevealTicket);
  pendingRevealTicket = null;
}

/* ---------- 渲染 ---------- */
function renderPrizeShowcase() {
  const box = $('prizeShowcase');
  if (!box) return;
  const a = getAward(state.current);
  const url = a && a.image ? a.image : '';
  box.hidden = !url;
  if (!url) return;
  const img = $('prizeShowcaseImg');
  if (img.getAttribute('src') !== url) img.src = url;
  $('prizeShowcaseTitle').textContent = a.name || '';
  $('prizeShowcasePrize').textContent = a.prize || '';
}
function renderTicketBar() {
  $('statTotal').textContent = state.total;
  $('statWon').textContent = state.won;
  $('statLeft').textContent = Math.max(0, state.total - state.won);
  $('modalTicketTotal').value = state.total;
  $('modalRangeEnd').textContent = pad(state.total);
}
function renderAwardBar() {
  const a = getAward(state.current);
  $('awardName').textContent = a ? a.name : '未设置奖项';
  $('awardPrize').textContent = a && a.prize ? '奖品：' + a.prize : '奖品：未填写';
  const done = a ? awardProgress(a.name) : 0;
  const el = $('awardProgress');
  el.textContent = a ? `已完成 ${done}/${a.count}` : '';
  el.classList.toggle('done', !!a && done >= (Number(a.count) || 1));
  updateButtons();
  closeAwardSwitch();
}
function closeAwardSwitch() {
  $('awardSwitchMenu').hidden = true;
  $('btnAwardSwitch').setAttribute('aria-expanded', 'false');
}
function toggleAwardSwitch() {
  const menu = $('awardSwitchMenu');
  if (!menu.hidden) { closeAwardSwitch(); return; }
  menu.innerHTML = state.awards.map((a) => {
    const done = awardProgress(a.name), target = Number(a.count) || 1;
    const active = a.name === state.current;
    return `<button type="button" class="award-switch-item${active ? ' active' : ''}" data-award="${escapeHtml(a.name)}">` +
      `<span>${active ? '✓ ' : ''}${escapeHtml(a.name)}</span><small>${done}/${target}</small></button>`;
  }).join('');
  menu.hidden = false;
  $('btnAwardSwitch').setAttribute('aria-expanded', 'true');
}
async function switchCurrentAward(name) {
  closeAwardSwitch();
  if (!name || name === state.current) return;
  const pending = state.round && state.round.smashed
    ? state.round.smashed.filter((v) => !v).length : 0;
  if (pending > 0) {
    const ok = await askConfirm('切换奖项', `切换到「${name}」会清空当前轮次尚未砸开的 ${pending} 个金蛋，已中奖号码不受影响。确定继续吗？`);
    if (!ok) return;
  }
  try {
    await post('/api/awards/save', { awards: state.awards, current: name });
    await loadState();
    renderEggs();
    hideReveal();
    toast(`已切换到「${name}」，请点击「开始新一轮」抽取`);
  } catch (err) { toast('切换失败：' + err.message); }
}
function updateButtons() {
  const pending = state.round && state.round.smashed
    ? state.round.smashed.filter((v) => !v).length : 0;
  const busy = $('btnDraw').dataset.busy === '1' || $('btnSmashAll').dataset.busy === '1';
  $('btnDraw').disabled = busy || currentAwardDone() || pending > 0;
  $('btnSmashAll').disabled = busy || pending === 0;
  $('btnDraw').title = currentAwardDone() ? `「${state.current}」名额已满，请切换奖项或调整名额` : '';
}
function applyGridLayout(n) {
  const grid = $('eggGrid');
  const cols = n <= 5 ? Math.max(1, n) : 5;
  const rows = Math.max(1, Math.ceil(n / cols));
  grid.style.setProperty('--egg-cols', cols);
  grid.style.setProperty('--egg-rows', rows);
  grid.classList.toggle('dense', n > 20);

  const EGG_RATIO = 104 / 130;
  const compute = () => {
    const gap = parseFloat(getComputedStyle(grid).columnGap) || 8;
    const slotW = grid.clientWidth ? (grid.clientWidth - (cols - 1) * gap) / cols : 0;
    const slotH = grid.clientHeight ? (grid.clientHeight - (rows - 1) * gap) / rows : 0;
    if (slotW <= 0 || slotH <= 0) return;
    const dense = n > 20;
    const availW = Math.max(20, slotW - 12);
    const availH = Math.max(20, slotH - 12 - (dense ? 16 : 18));
    const h = Math.min(availH, availW / EGG_RATIO);
    const w = h * EGG_RATIO;
    grid.style.setProperty('--egg-w', `${Math.round(w)}px`);
    grid.style.setProperty('--egg-h', `${Math.round(h)}px`);
    const fontBase = dense ? slotH : h;
    const scale = Math.max(0.42, Math.min(1.15, fontBase / 175));
    grid.style.setProperty('--prize-no-size', `${Math.round(46 * scale)}px`);
    grid.style.setProperty('--prize-dept-size', `${Math.round(20 * scale)}px`);
  };
  compute();
  requestAnimationFrame(compute);
}
function renderEggs(animate = false) {
  const grid = $('eggGrid');
  grid.innerHTML = '';
  const hasRound = !!(state.round && state.round.tickets.length);
  $('emptyState').hidden = hasRound;
  if (!hasRound) { $('stageCount').textContent = '0 / 0'; return; }
  applyGridLayout(state.round.tickets.length);
  state.round.tickets.forEach((ticket, i) => {
    const smashed = !!state.round.smashed[i];
    const slot = document.createElement('div');
    slot.className = 'egg-slot' + (smashed ? ' smashed' : '');
    slot.dataset.index = i;
    slot.innerHTML = `
      <div class="egg-badge">${smashed ? '已中奖' : '待砸开'}</div>
      <div class="egg">
        <div class="egg-shell"></div>
        <div class="egg-prize">
          <div class="prize-ticket">${escapeHtml(fmtTicket(ticket))}</div>
          <div class="prize-award">${escapeHtml(state.round.award || '')}</div>
        </div>
      </div>
      <div class="egg-status">${smashed ? '' : '点击砸开'}</div>`;
    if (!smashed) slot.addEventListener('click', onEggClick);
    if (animate) {
      slot.style.setProperty('--i', i);
      slot.classList.add('entering');
      slot.addEventListener('animationend', (e) => { if (e.target === slot) slot.classList.remove('entering'); });
    }
    grid.appendChild(slot);
  });
  $('stageCount').textContent = `${state.round.smashed.filter(Boolean).length} / ${state.round.tickets.length}`;
}
function renderWinners(newTicket = null) {
  const list = $('winnerList');
  list.innerHTML = '';
  $('winnerCount').textContent = state.winners.length;
  $('winnerEmpty').hidden = state.winners.length > 0;
  const present = [...new Set(state.winners.map((w) => w.award).filter(Boolean))];
  const colorMap = new Map();
  present.forEach((name, i) => colorMap.set(name, AWARD_COLOR_CLASSES[i % AWARD_COLOR_CLASSES.length]));
  // /api/winners 已按最新在前返回，这里再按时间倒序兜底；全部记录都展示，不截断
  const show = [...state.winners]
    .sort((a, b) => (Number(b.wonAt) || 0) - (Number(a.wonAt) || 0));
  const frag = document.createDocumentFragment();
  show.forEach((w) => {
    const li = document.createElement('li');
    li.className = 'winner-item' + (w.ticket === newTicket ? ' is-new' : '');
    li.innerHTML = `
      <div class="winner-ticket-badge">${escapeHtml(pad(w.ticket))}</div>
      <div class="winner-info">
        <div class="winner-name">幸运号码 ${escapeHtml(fmtTicket(w.ticket))}</div>
        <div class="winner-meta">${w.award ? `<span class="winner-award ${colorMap.get(w.award) || ''}">${escapeHtml(w.award)}</span>` : ''}第 ${w.round} 轮 · 第 ${w.egg} 号金蛋</div>
      </div>
      <div class="winner-time">${fmtTime(w.wonAt)}</div>`;
    frag.appendChild(li);
  });
  list.appendChild(frag);
}
function renderAll(animate = false) {
  renderTicketBar(); renderAwardBar(); renderEggs(animate); renderWinners();
}

/* ---------- 中奖大字弹出时的礼花彩条 ----------
   参照「幸运抽奖」揭晓撒花：从卡片上方中央向两侧喷射小方片，
   重力抛物线下落并逐帧淡出，盖在卡片之上、不挡点击。 */
const CONFETTI_COLORS = ['#f7cf6a', '#fff0c0', '#e8433f', '#ffd700', '#c8912a'];
let confettiRAF = null;
let confettiParts = [];
function stopConfetti() {
  if (confettiRAF) { cancelAnimationFrame(confettiRAF); confettiRAF = null; }
  confettiParts = [];
  const cv = $('confettiCanvas');
  if (cv) {
    const ctx = cv.getContext('2d');
    ctx.clearRect(0, 0, cv.width, cv.height);
  }
}
function startConfetti() {
  stopConfetti();
  const cv = $('confettiCanvas');
  if (!cv) return;
  const w = window.innerWidth, h = window.innerHeight;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
  const ctx = cv.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const S = Math.max(.7, Math.min(1.4, h / 900));
  // 中心密、边缘疏的近似高斯分布，避免起爆瞬间排成一条横线
  const gauss = () => (Math.random() + Math.random() + Math.random()) / 3 - .5;
  // 以 60fps 为基准换算成秒，保证高刷屏速度一致
  for (let i = 0; i < 160; i++) {
    confettiParts.push({
      x: w / 2 + gauss() * w * .6,
      y: h * .32 + gauss() * h * .24,
      vx: (Math.random() - .5) * 9.5 * 60 * S,
      vy: (-Math.random() * 10 - 1) * 60 * S,
      g: (.22 + Math.random() * .12) * 3600 * S,
      size: (4 + Math.random() * 6) * S,
      color: CONFETTI_COLORS[(Math.random() * CONFETTI_COLORS.length) | 0],
      rot: Math.random() * Math.PI * 2,
      vr: (Math.random() - .5) * .3 * 60,
      delay: Math.random() * .14,
      life: 1
    });
  }
  const t0 = performance.now();
  let last = t0;
  function frame(now) {
    const dt = Math.min(.033, Math.max(.001, (now - last) / 1000));
    last = now;
    const k = dt * 60;
    ctx.clearRect(0, 0, w, h);
    confettiParts = confettiParts.filter((p) => {
      if (now - t0 < p.delay * 1000) return true;
      p.vy += p.g * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.rot += p.vr * dt;
      p.life -= .008 * k;
      if (p.y > h + 20 || p.life <= 0) return false;
      ctx.save();
      ctx.globalAlpha = Math.max(0, p.life);
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rot);
      ctx.fillStyle = p.color;
      ctx.fillRect(-p.size / 2, -p.size / 2, p.size, p.size * .6);
      ctx.restore();
      return true;
    });
    if (confettiParts.length) confettiRAF = requestAnimationFrame(frame);
    else { ctx.clearRect(0, 0, w, h); confettiRAF = null; }
  }
  confettiRAF = requestAnimationFrame(frame);
}

/* ---------- 中央大字展示 ---------- */
function showReveal(winner) {
  pendingRevealTicket = winner ? winner.ticket : null;
  $('revealAward').textContent = winner.award || '';
  $('revealName').textContent = pad(winner.ticket);
  $('revealTicketLabel').textContent = '幸运号码 ' + fmtTicket(winner.ticket);
  $('revealMeta').textContent = `第 ${winner.round} 轮 · 第 ${winner.egg} 号金蛋 · 共 ${state.total} 个号码`;
  $('reveal').hidden = false;
  const card = $('revealCard');
  card.style.animation = 'none'; void card.offsetWidth; card.style.animation = '';
  startConfetti();
  clearTimeout(revealTimer);
  revealTimer = setTimeout(hideReveal, 3000);
}
function hideReveal() {
  $('reveal').hidden = true;
  stopConfetti();
  clearTimeout(revealTimer);
  revealTimer = null;
  flushResults();
}
$('reveal').addEventListener('click', hideReveal);

/* ---------- 音效（砸蛋用 egg.mp3，抽取用 Web Audio 合成） ---------- */
let audioCtx = null;
function getAudioCtx() {
  if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  if (audioCtx.state === 'suspended') audioCtx.resume();
  return audioCtx;
}
function playSmashSound() {
  try {
    const base = $('smashSfx');
    const sfx = base.cloneNode();
    sfx.volume = 0.8;
    const p = sfx.play();
    if (p && p.catch) p.catch((e) => console.warn('砸蛋音效播放失败：', e));
  } catch (e) { console.warn('砸蛋音效不可用：', e); }
}
function playDrawSound() {
  try {
    const ctx = getAudioCtx();
    const now = ctx.currentTime;
    [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => {
      const t = now + i * 0.11;
      const o = ctx.createOscillator();
      o.type = 'triangle';
      o.frequency.value = f;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.13, t + 0.03);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.45);
      o.connect(g).connect(ctx.destination);
      o.start(t); o.stop(t + 0.5);
    });
    const len = Math.floor(ctx.sampleRate * 0.5);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 1.5);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(400, now);
    filter.frequency.exponentialRampToValueAtTime(2600, now + 0.5);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.1, now);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.5);
    src.connect(filter).connect(g).connect(ctx.destination);
    src.start(now);
  } catch (e) { console.warn('抽取音效不可用：', e); }
}

/* ---------- 视觉特效 ---------- */
// 同一颗金蛋沿放射状不规则裂纹切出棱角壳片，炸开后淡出（无水滴、无彩带）
function shellBurst(slot, seed) {
  const egg = slot.querySelector('.egg');
  if (!egg || egg.querySelector('.shell-burst')) return;
  let s = (seed * 2654435761) >>> 0;
  const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  const f = n => Number(n).toFixed(1);
  const N = 8, CX = 52, CY = 40;
  // 蛋轮廓近似（与 #shellSil 一致）
  const eggPt = a => {
    const x = 52 + 40 * Math.cos(a) * (1 + .14 * Math.sin(a));
    const y = 65 + 59 * Math.sin(a);
    return [x, y];
  };
  // 9 条从敲击点向外的不规则折线裂纹，相邻壳片共享同一条裂纹
  const rays = [];
  for (let i = 0; i < N; i++) {
    const a = (i / N) * Math.PI * 2 - Math.PI / 2 + (rnd() - .5) * .18;
    const [ex, ey] = eggPt(a);
    const pts = [[CX, CY]];
    for (let k = 1; k <= 3; k++) {
      const t = k / 4;
      const nx = -(ey - CY), ny = ex - CX;
      const len = Math.hypot(nx, ny) || 1;
      const jitter = (rnd() - .5) * 13 * Math.sin(Math.PI * t);
      pts.push([CX + (ex - CX) * t + nx / len * jitter,
                CY + (ey - CY) * t + ny / len * jitter]);
    }
    pts.push([ex, ey]);
    rays.push({ a, pts });
  }
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'shell-burst');
  svg.setAttribute('viewBox', '0 0 104 130');
  const shards = [];
  for (let i = 0; i < N; i++) {
    const r0 = rays[i], r1 = rays[(i + 1) % N];
    // 外缘弧线（从 r0 端点到 r1 端点，逆时针）
    let a0 = r0.a, a1 = r1.a;
    if (a1 < a0) a1 += Math.PI * 2;
    const arc = [];
    const steps = 5;
    for (let k = 0; k <= steps; k++) arc.push(eggPt(a0 + (a1 - a0) * k / steps));
    const poly = [...r0.pts, ...arc.slice(1), ...r1.pts.slice().reverse()];
    const d = poly.map((p, k) => (k ? 'L' : 'M') + f(p[0]) + ',' + f(p[1])).join(' ') + ' Z';
    // 裂纹边（象牙白厚断口 + 内侧暗线），外弧亮金轮廓
    const crackD = [...r0.pts, ...r1.pts.slice().reverse()]
      .map((p, k) => (k ? 'L' : 'M') + f(p[0]) + ',' + f(p[1])).join(' ');
    const outerD = arc.map((p, k) => (k ? 'L' : 'M') + f(p[0]) + ',' + f(p[1])).join(' ');
    // 质心方向决定飞散方向
    const midA = (a0 + a1) / 2;
    const [mx, my] = eggPt(midA);
    const dx = (mx - CX) * (.55 + rnd() * .45);
    const dy = (my - CY) * (.55 + rnd() * .45) - 4;
    const rot = (rnd() - .5) * 130;
    shards.push(`<g class="sb-piece" data-dx="${f(dx)}" data-dy="${f(dy)}" data-rot="${f(rot)}" filter="url(#shellFlyShadow)">
      <path d="${d}" fill="url(#shellUni)"/>
      <path d="${d}" fill="url(#shellSpec)"/>
      <path d="${outerD}" fill="none" stroke="url(#shellRim)" stroke-width=".85" stroke-linecap="round"/>
      <path d="${crackD}" fill="none" stroke="#fff3d2" stroke-opacity=".95" stroke-width="1.3" stroke-linejoin="round"/>
      <path d="${crackD}" fill="none" stroke="#8b4b10" stroke-opacity=".4" stroke-width=".45" stroke-linejoin="round" transform="translate(.3,.6)"/>
    </g>`);
  }
  svg.innerHTML = shards.join('');
  egg.appendChild(svg);
  svg.querySelectorAll('.sb-piece').forEach((g, i) => {
    const dx = +g.dataset.dx, dy = +g.dataset.dy, rot = +g.dataset.rot;
    g.animate([
      { transform: 'translate(0px,0px) rotate(0deg) scale(1)', opacity: 1 },
      { transform: `translate(${f(dx * .62)}px,${f(dy * .62 - 5)}px) rotate(${f(rot * .55)}deg) scale(.94)`, opacity: 1, offset: .42 },
      { transform: `translate(${f(dx)}px,${f(dy)}px) rotate(${f(rot)}deg) scale(.72)`, opacity: 0 }
    ], { duration: 600, delay: (i % 5) * 12, easing: 'cubic-bezier(.2,.72,.3,1)', fill: 'forwards' });
  });
  setTimeout(() => svg.remove(), 800);
}

function showHammerHit(x, y) {
  const el = document.createElement('div');
  el.className = 'hammer-hit';
  el.style.left = x + 'px'; el.style.top = y + 'px';
  el.innerHTML = HAMMER_SVG;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 420);
}
/* ---------- 抽奖核心 ---------- */
async function onDraw() {
  const a = getAward(state.current);
  if (!a) { toast('请先在奖项设置中添加奖项'); return; }
  $('btnDraw').dataset.busy = '1';
  updateButtons();
  hideReveal();
  const startedAt = Date.now();
  $('drawSub').textContent = `第 ${state.roundNo + 1} 轮 · ${a.count} 个号码即将揭晓`;
  $('drawOverlay').hidden = false;
  $('eggGrid').innerHTML = '';
  $('eggGrid').classList.add('busy');
  $('emptyState').hidden = true;
  $('stageCount').textContent = '抽取中…';
  playDrawSound();
  try {
    const data = await post('/api/draw', { count: a.count, award: a.name });
    const wait = Math.max(0, 750 - (Date.now() - startedAt));
    if (wait) await new Promise((r) => setTimeout(r, wait));
    await loadState();
    renderEggs(true);
    toast(`第 ${data.round.roundNo} 轮抽出 ${data.tickets.length} 个幸运号码，开始砸蛋！`);
  } catch (err) {
    console.error(err);
    toast('抽取失败：' + err.message);
    await loadState().catch(() => {});
    renderEggs();
  } finally {
    $('drawOverlay').hidden = true;
    delete $('btnDraw').dataset.busy;
    updateButtons();
    setTimeout(() => $('eggGrid').classList.remove('busy'), (state.round ? state.round.tickets.length : 10) * 70 + 650);
  }
}

async function onEggClick(e) {
  const slot = e.currentTarget;
  const idx = Number(slot.dataset.index);
  if (!state.round || state.round.smashed[idx] || slot.classList.contains('shaking')) return;

  slot.classList.add('shaking');
  showHammerHit(e.clientX, e.clientY);
  playSmashSound();
  try {
    const data = await post('/api/smash', { index: idx, award: state.current });
    setTimeout(() => {
      slot.classList.remove('shaking');
      slot.classList.add('smashed', 'burst');
      shellBurst(slot, data.winner ? data.winner.ticket : idx + 1);
      slot.querySelector('.egg-badge').textContent = '已中奖';
      slot.querySelector('.egg-status').textContent = '';
      slot.removeEventListener('click', onEggClick);
      showReveal(data.winner);
    }, 280);
    await loadState(true);
    $('stageCount').textContent = `${state.round.smashed.filter(Boolean).length} / ${state.round.tickets.length}`;
  } catch (err) {
    slot.classList.remove('shaking');
    console.error(err);
    toast('砸蛋失败：' + err.message);
  }
}

async function onSmashAll() {
  const pending = state.round && state.round.smashed
    ? state.round.smashed.filter((v) => !v).length : 0;
  if (!pending) return;
  const ok = await askConfirm('一键全砸', `将砸开当前轮剩余 ${pending} 个金蛋，全部计入幸运号码。确定继续吗？`);
  if (!ok) return;

  $('btnSmashAll').dataset.busy = '1';
  $('btnDraw').dataset.busy = '1';
  updateButtons();
  try {
    const data = await post('/api/smash/all', { award: state.current });
    for (let k = 0; k < Math.min(data.winners.length, 6); k++) {
      setTimeout(playSmashSound, k * 110);
    }
    document.querySelectorAll('.egg-slot').forEach((slot, i) => {
      if (slot.classList.contains('smashed') || !data.smashed[i]) return;
      slot.classList.remove('shaking');
      slot.classList.add('smashed', 'burst');
      shellBurst(slot, state.round && state.round.tickets ? state.round.tickets[i] : i + 1);
      slot.querySelector('.egg-badge').textContent = '已中奖';
      slot.querySelector('.egg-status').textContent = '';
      slot.removeEventListener('click', onEggClick);
    });
    await loadState();
    if (state.round) {
      $('stageCount').textContent = `${state.round.smashed.filter(Boolean).length} / ${state.round.tickets.length}`;
    }
    hideReveal();
    toast(`已砸开 ${data.winners.length} 个金蛋，幸运号码已更新`);
  } catch (err) {
    console.error(err);
    toast('一键全砸失败：' + err.message);
    await loadState().catch(() => {});
    renderEggs();
  } finally {
    delete $('btnSmashAll').dataset.busy;
    delete $('btnDraw').dataset.busy;
    updateButtons();
  }
}

/* ---------- 号码设置 ---------- */
function openTicketModal() {
  $('modalTicketTotal').value = state.total;
  $('modalRangeEnd').textContent = pad(state.total);
  $('ticketModal').hidden = false;
}
async function applyTotal(raw) {
  const total = Math.max(1, Math.min(9999, parseInt(raw, 10) || 1));
  const ok = await askConfirm('重设号码范围', `将号码总数设为 ${total} 个（编号 001 ~ ${pad(total)}），并清空当前中奖记录与轮次。确定继续吗？`);
  if (!ok) return false;
  try {
    await post('/api/ticket/setup', { total });
    await loadState();
    renderEggs();
    hideReveal();
    toast(`号码范围已设为 1 ~ ${total} 共 ${total} 个`);
    return true;
  } catch (err) {
    toast('设置失败：' + err.message);
    return false;
  }
}

/* ---------- 奖项设置 ---------- */
function awardImageCellHtml(url) {
  return `<div class="award-image-cell${url ? ' has-image' : ''}" title="点击上传奖品图（需 1:1 正方形）">
    ${url ? `<img src="${escapeHtml(url)}" alt="奖品图" /><button class="award-image-clear" type="button" title="移除奖品图">×</button>` : '<span>＋</span>'}
    <input class="award-image-input" type="file" accept="image/png,image/jpeg,image/webp,image/gif" />
    <input class="award-image-url" value="${escapeHtml(url)}" />
  </div>`;
}
function awardRowHtml(a) {
  const checked = state.current === a.name ? ' checked' : '';
  const done = awardProgress(a.name), target = Number(a.count) || 1;
  return `<div class="award-row">
    <input type="radio" name="currentAward" class="award-current-radio"${checked} />
    <input class="award-name-input" value="${escapeHtml(a.name)}" placeholder="如：特等奖" />
    <input class="award-prize-input" value="${escapeHtml(a.prize || '')}" placeholder="如：iPhone 16 Pro" />
    ${awardImageCellHtml(a.image || '')}
    <input class="award-count-input" type="number" min="1" max="999" value="${target}" />
    <span class="award-progress-cell${done >= target ? ' done' : ''}">${done}/${target}</span>
    <button class="award-del" type="button" title="删除该奖项">×</button>
  </div>`;
}
async function openAwards() {
  const data = await api('/api/awards');
  state.awards = data.awards || [];
  state.current = (data.current && typeof data.current === 'object')
    ? (data.current.name || '') : (data.current || '');
  $('awardsRows').innerHTML = state.awards.map(awardRowHtml).join('');
  $('awardsModal').hidden = false;
}
function askConfirm(title, text) {
  $('confirmTitle').textContent = title;
  $('confirmText').textContent = text;
  $('confirmModal').hidden = false;
  return new Promise((resolve) => { confirmResolver = resolve; });
}
function resolveConfirm(value) {
  $('confirmModal').hidden = true;
  const r = confirmResolver;
  confirmResolver = null;
  if (r) r(value);
}

/* ---------- 事件绑定 ---------- */
$('btnDraw').addEventListener('click', onDraw);
$('btnSmashAll').addEventListener('click', onSmashAll);
$('btnTicketSetup').addEventListener('click', openTicketModal);
$('modalTicketTotal').addEventListener('input', () => {
  const v = Math.max(1, Math.min(9999, parseInt($('modalTicketTotal').value, 10) || 1));
  $('modalRangeEnd').textContent = pad(v);
});
$('btnSaveTicket').addEventListener('click', async () => {
  if (await applyTotal($('modalTicketTotal').value)) $('ticketModal').hidden = true;
});
$('btnAwards').addEventListener('click', () => openAwards().catch((e) => toast(e.message)));
$('btnAwardSwitch').addEventListener('click', (e) => { e.stopPropagation(); toggleAwardSwitch(); });
$('awardSwitchMenu').addEventListener('click', (e) => {
  const item = e.target.closest('.award-switch-item');
  if (item) switchCurrentAward(item.dataset.award).catch((err) => toast(err.message));
});
document.addEventListener('click', (e) => {
  if (!e.target.closest('.award-switch-wrap')) closeAwardSwitch();
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeAwardSwitch(); });
$('btnAddAward').addEventListener('click', () => {
  $('awardsRows').insertAdjacentHTML('beforeend', awardRowHtml({ name: '', prize: '', count: 1 }));
  const rows = $('awardsRows').children;
  rows[rows.length - 1].querySelector('.award-name-input').focus();
});
$('awardsRows').addEventListener('click', (e) => {
  if (e.target.classList.contains('award-image-clear')) {
    e.stopPropagation();
    e.target.closest('.award-image-cell').outerHTML = awardImageCellHtml('');
    return;
  }
  const cell = e.target.closest('.award-image-cell');
  if (cell) {
    if (cell.dataset.uploading) return;
    const input = cell.querySelector('.award-image-input');
    if (input) input.click();
    return;
  }
  if (!e.target.classList.contains('award-del')) return;
  e.target.closest('.award-row').remove();
  if (!$('awardsRows').children.length) {
    $('awardsRows').insertAdjacentHTML('beforeend', awardRowHtml({ name: '', prize: '', count: 1 }));
  }
});
async function uploadAwardImageFile(file, cell) {
  cell.dataset.uploading = '1';
  cell.innerHTML = '<span>…</span>';
  try {
    const fd = new FormData();
    fd.append('file', file);
    const res = await fetch(`${API_BASE}/api/awards/image`, { method: 'POST', body: fd });
    const data = await res.json();
    if (!data.ok) throw new Error(data.error || '上传失败');
    cell.outerHTML = awardImageCellHtml(data.url);
    toast('奖品图已上传，点「保存设置」生效');
  } catch (err) {
    cell.outerHTML = awardImageCellHtml('');
    toast('图片上传失败：' + err.message);
  }
}
$('awardsRows').addEventListener('change', (e) => {
  if (!e.target.classList.contains('award-image-input')) return;
  const file = e.target.files && e.target.files[0];
  if (!file) return;
  const cell = e.target.closest('.award-image-cell');
  const objectUrl = URL.createObjectURL(file);
  const probe = new Image();
  probe.onload = () => {
    const w = probe.naturalWidth, h = probe.naturalHeight;
    URL.revokeObjectURL(objectUrl);
    if (w !== h) {
      e.target.value = '';
      toast('奖品图需为 1:1 正方形，当前为 ' + w + '×' + h);
      return;
    }
    uploadAwardImageFile(file, cell);
  };
  probe.onerror = () => {
    URL.revokeObjectURL(objectUrl);
    e.target.value = '';
    toast('无法读取该图片，请重新选择');
  };
  probe.src = objectUrl;
});
$('btnSaveAwards').addEventListener('click', async () => {
  const rows = Array.from($('awardsRows').children);
  const list = rows.map((r) => {
    const urlEl = r.querySelector('.award-image-url');
    return {
      name: r.querySelector('.award-name-input').value.trim(),
      prize: r.querySelector('.award-prize-input').value.trim(),
      image: urlEl ? urlEl.value.trim() : '',
      count: parseInt(r.querySelector('.award-count-input').value, 10) || 1,
    };
  }).filter((a) => a.name);
  if (!list.length) { toast('请至少填写一个奖项名称'); return; }
  const checked = rows.find((r) => r.querySelector('.award-current-radio').checked);
  const current = checked ? checked.querySelector('.award-name-input').value.trim() : list[0].name;
  try {
    const data = await post('/api/awards/save', { awards: list, current });
    await loadState();
    renderEggs();
    $('awardsModal').hidden = true;
    if (data.roundCleared) {
      clearTimeout(revealTimer);
      hideReveal();
      toast(`已切换到「${data.current}」，请点击「开始新一轮」抽取`);
    } else {
      toast(`奖项设置已保存，当前奖项：${data.current}`);
    }
  } catch (err) { toast('保存失败：' + err.message); }
});
$('btnClear').addEventListener('click', async () => {
  if (!state.winners.length && !state.round) { toast('当前没有中奖记录'); return; }
  const ok = await askConfirm('清空中奖记录', `将清空 ${state.winners.length} 个幸运号码与当前轮次，全部 ${state.total} 个号码重新进入抽奖池。奖项配置保留。确定继续吗？`);
  if (!ok) return;
  try {
    await post('/api/clear');
    await loadState();
    renderEggs();
    hideReveal();
    toast(`已清空，${state.total} 个号码全部回到抽奖池`);
  } catch (err) { toast('清空失败：' + err.message); }
});

/* ---------- 背景音乐（默认不播放，点击后播放 / 暂停） ---------- */
const bgm = $('bgm');
bgm.volume = 0.25;
$('btnMusic').addEventListener('click', async () => {
  if (!bgm.paused) { bgm.pause(); return; }
  try { await bgm.play(); }
  catch (e) { toast('音乐播放失败：' + e.message); }
});
bgm.addEventListener('play', () => {
  $('btnMusic').classList.add('playing');
  $('musicIcon').textContent = '♪';
  $('btnMusic').title = '暂停音乐';
});
bgm.addEventListener('pause', () => {
  $('btnMusic').classList.remove('playing');
  $('musicIcon').textContent = '♫';
  $('btnMusic').title = '播放音乐';
});
bgm.addEventListener('error', () => toast('音乐文件加载失败，请确认 Bingo.mp3 存在'));

$('confirmOk').addEventListener('click', () => resolveConfirm(true));
$('confirmCancel').addEventListener('click', () => resolveConfirm(false));
document.querySelectorAll('[data-close]').forEach((btn) => {
  btn.addEventListener('click', () => { $(btn.dataset.close).hidden = true; });
});
document.querySelectorAll('.modal').forEach((modal) => {
  modal.addEventListener('click', (e) => {
    if (e.target === modal && modal.id !== 'confirmModal') modal.hidden = true;
  });
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    $('ticketModal').hidden = true;
    $('awardsModal').hidden = true;
    if (confirmResolver) resolveConfirm(false);
  }
});
window.addEventListener('resize', () => {
  if (state.round && state.round.tickets.length) applyGridLayout(state.round.tickets.length);
});

/* ---------- 初始化 ---------- */
async function init() {
  try {
    await loadState();
    renderEggs();
  } catch (err) {
    console.error(err);
    toast(err.message);
  }
}
init();
