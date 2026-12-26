/* ===========================================================
   年会抽奖 · 砸金蛋（前后端分离）
   前端：本文件负责交互与渲染
   后端：Python Flask  ->  http://127.0.0.1:8000
   数据库：本地 SQLite  lottery.db（user_list / winner_list / lottery_state）
   =========================================================== */

const $ = (id) => document.getElementById(id);
const API_BASE = new URLSearchParams(location.search).get('api') || 'http://127.0.0.1:8000';
let participants = [];   // 当前轮抽中的人（按蛋序号）
let winners = [];
let awards = [];
let currentAward = null;
let awardProgress = {};   // 各奖项已中奖人数（砸蛋完成后累计）
let eligibleLeft = 0;   // 尚未参与过抽奖的人数
let round = null;
let confirmResolver = null;
let toastTimer = null;
let revealTimer = null;

/* ---------- 小锤子光标 ---------- */
const HAMMER_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="36" height="36" viewBox="0 0 36 36"><g transform="rotate(45 18 18)"><rect x="16" y="14" width="4" height="19" rx="2" fill="#9a6330" stroke="#5e3413" stroke-width="1"/><rect x="8" y="5" width="20" height="10" rx="2.5" fill="#f2d075" stroke="#8a6418" stroke-width="1.5"/><rect x="9" y="6" width="4" height="8" rx="1.5" fill="#fff3c4" opacity=".7"/></g></svg>`;
document.body.style.setProperty(
  '--hammer-cursor',
  `url("data:image/svg+xml,${encodeURIComponent(HAMMER_SVG)}") 24 12`
);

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

async function loadState() {
  const [state, win] = await Promise.all([api('/api/state'), api('/api/winners')]);
  winners = win.winners;
  round = state.round;
  participants = state.roundPeople || [];
  $('statTotal').textContent = state.total;
  $('statWon').textContent = state.won;
  eligibleLeft = state.remaining != null ? state.remaining : state.left;
  $('statLeft').textContent = eligibleLeft;
  $('demoBanner').hidden = !state.demo;
  awards = state.awards || [];
  currentAward = state.currentAward || null;
  awardProgress = state.awardProgress || {};
  renderAwardBar();
  renderEggs();
  renderWinners();
}

/* ---------- 工具 ---------- */
function escapeHtml(str) {
  return String(str == null ? '' : str).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function toast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 3000);
}
function fmtTime(ts) {
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
function applyGridLayout(n) {
  const grid = $('eggGrid');
  const cols = n <= 5 ? Math.max(1, n) : 5;
  const rows = Math.max(1, Math.ceil(n / cols));
  grid.style.setProperty('--egg-cols', cols);
  grid.style.setProperty('--egg-rows', rows);
  grid.classList.toggle('dense', n > 20);

  // 固定蛋形比例（104:130，与 CSS 的 border-radius 设计一致），
  // 只按可用空间等比缩放，绝不按格子宽高比拉伸，避免金蛋变形。
  const EGG_RATIO = 104 / 130; // 宽 / 高
  const compute = () => {
    const gap = parseFloat(getComputedStyle(grid).columnGap) || 8;
    const slotW = grid.clientWidth ? (grid.clientWidth - (cols - 1) * gap) / cols : 0;
    const slotH = grid.clientHeight ? (grid.clientHeight - (rows - 1) * gap) / rows : 0;
    if (slotW <= 0 || slotH <= 0) return;
    const dense = n > 20;
    const availW = Math.max(20, slotW - 12);
    // 状态文字现在密集模式下也显示，需预留其高度，否则会溢出卡片下边缘
    const availH = Math.max(20, slotH - 12 - (dense ? 16 : 18));
    // 在可用宽高中取最大的、符合蛋形比例的内接尺寸：宽度不足则以宽为准，否则以高为准
    const h = Math.min(availH, availW / EGG_RATIO);
    const w = h * EGG_RATIO;
    grid.style.setProperty('--egg-w', `${Math.round(w)}px`);
    grid.style.setProperty('--egg-h', `${Math.round(h)}px`);
    // 密集模式信息铺满卡片，字号按卡片高度算（比蛋体大），保证清晰可读
    const fontBase = dense ? slotH : h;
    const scale = Math.max(0.42, Math.min(1.15, fontBase / 175));
    grid.style.setProperty('--prize-crown-size', `${Math.round(40 * scale)}px`);
    grid.style.setProperty('--prize-name-size', `${Math.round(38 * scale)}px`);
    grid.style.setProperty('--prize-no-size', `${Math.round(24 * scale)}px`);
    grid.style.setProperty('--prize-dept-size', `${Math.round(20 * scale)}px`);
    fitPrizeText();
  };
  compute();
  requestAnimationFrame(compute);
}

// 姓名/部门字数不定：按实际文本宽度自适应字号，保证完整显示不被省略号截断
function fitPrizeText() {
  const grid = $('eggGrid');
  if (!grid) return;
  grid.querySelectorAll('.egg-slot').forEach((slot) => {
    const box = slot.querySelector('.egg-prize');
    if (!box) return;
    const avail = box.clientWidth;
    if (!avail) return;
    ['.prize-name', '.prize-no', '.prize-dept'].forEach((sel) => {
      const el = box.querySelector(sel);
      if (!el || !el.textContent.trim()) return;
      el.style.fontSize = ''; // 先回到 CSS 变量给的基准字号
      let size = parseFloat(getComputedStyle(el).fontSize) || 16;
      let guard = 0;
      // nowrap + overflow:hidden 时 scrollWidth 反映真实文本宽度，逐步缩小直到放得下
      while (el.scrollWidth > avail && size > 7 && guard++ < 60) {
        size -= 1;
        el.style.fontSize = size + 'px';
      }
    });
  });
}
window.addEventListener('resize', () => {
  if (round && round.assigned && round.assigned.length) applyGridLayout(round.assigned.length);
});

/* ---------- 渲染 ---------- */
function renderStats() {
  $('statWon').textContent = winners.length;
  $('statLeft').textContent = eligibleLeft;
}
function renderAwardBar() {
  const name = currentAward && currentAward.name;
  const target = currentAward ? Number(currentAward.count) || 0 : 0;
  const done = name ? Number(awardProgress[name] || 0) : 0;
  $('awardName').textContent = name || '未设置奖项';
  $('awardPrize').textContent = currentAward && currentAward.prize
    ? '奖品：' + currentAward.prize : '奖品：未填写';
  const progress = $('awardProgress');
  progress.textContent = target ? `已完成 ${done}/${target}` : '';
  progress.classList.toggle('done', target > 0 && done >= target);
  applyAwardCount();
  updateActionButtons();
}
function applyAwardCount() {
  const n = Math.max(1, Math.min(60, Number(currentAward && currentAward.count) || 1));
  $('drawCount').textContent = n;
}
function currentAwardDone() {
  const name = currentAward && currentAward.name;
  if (!name) return false;
  return Number(awardProgress[name] || 0) >= (Number(currentAward.count) || 1);
}
function hasPendingEggs() {
  return !!(round && round.assigned && round.smashed && round.smashed.some((v) => !v));
}
function updateActionButtons() {
  const btn = $('btnDraw');
  const all = $('btnSmashAll');
  const done = currentAwardDone();
  const pendingCount = round && round.assigned && round.smashed
    ? round.smashed.filter((v) => !v).length : 0;
  const pending = pendingCount > 0;
  const busy = btn.dataset.busy === '1' || all.dataset.busy === '1';
  btn.disabled = busy || done || pending;
  btn.title = done
    ? `「${currentAward.name}」已完成 ${currentAward.count} 人`
    : pending ? '请先砸完当前轮次剩余金蛋' : '';
  all.disabled = busy || !pending;
  all.title = pending ? `砸开剩余 ${pendingCount} 个金蛋` : '当前没有待砸金蛋';
}
function renderEggs(animate = false) {
  const grid = $('eggGrid');
  grid.innerHTML = '';
  const hasRound = !!round && round.assigned.length > 0;
  $('emptyState').hidden = hasRound;
  if (!hasRound) {
    $('stageCount').textContent = '0 / 0';
    return;
  }
  applyGridLayout(round.assigned.length);
  round.assigned.forEach((workNo, i) => {
    const p = participants[i];
    const smashed = !!round.smashed[i];
    const slot = document.createElement('div');
    slot.className = 'egg-slot' + (smashed ? ' smashed' : '');
    slot.dataset.index = i;
    slot.innerHTML = `
      <div class="egg-badge">${smashed ? '已中奖' : '待砸开'}</div>
      <div class="egg">
        <div class="egg-shell"><span class="egg-num">NO.${i + 1}</span></div>
        <div class="egg-shards"><i></i><i></i><i></i><i></i><i></i><i></i></div>
        <div class="egg-prize">
          <div class="prize-crown">👑</div>
          <div class="prize-name">${escapeHtml(p ? p.name : '???')}</div>
          <div class="prize-no">${escapeHtml(p ? p.workNo : '')}</div>
          <div class="prize-dept">${escapeHtml(p ? p.dept : '')}</div>
        </div>
      </div>
      <div class="egg-status">${smashed ? '🎉 已中奖' : '点击砸开'}</div>`;
    if (!smashed) slot.addEventListener('click', onEggClick);
    if (animate) {
      slot.style.setProperty('--i', i);
      slot.classList.add('entering');
      slot.addEventListener('animationend', (e) => {
        if (e.target === slot) slot.classList.remove('entering');
      });
    }
    grid.appendChild(slot);
  });
  $('stageCount').textContent = `${round.smashed.filter(Boolean).length} / ${round.assigned.length}`;
  fitPrizeText();
}
const AWARD_COLOR_CLASSES = ['wa-red', 'wa-gold', 'wa-teal', 'wa-blue', 'wa-purple', 'wa-pink', 'wa-orange', 'wa-lime', 'wa-cyan', 'wa-magenta'];
function awardColorClass(name) {
  let h = 0;
  for (const ch of String(name)) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  return AWARD_COLOR_CLASSES[h % AWARD_COLOR_CLASSES.length];
}
function renderWinners() {
  const list = $('winnerList');
  list.innerHTML = '';
  $('winnerCount').textContent = winners.length;
  $('winnerEmpty').hidden = winners.length > 0;
  const present = [...new Set(winners.map((w) => w.award).filter(Boolean))];
  const usedColors = new Set();
  const colorMap = new Map();
  present.forEach((name) => {
    const cls = AWARD_COLOR_CLASSES.find((c) => !usedColors.has(c)) || awardColorClass(name);
    colorMap.set(name, cls); usedColors.add(cls);
  });
  winners.forEach((w) => {
    const li = document.createElement('li');
    li.className = 'winner-item';
    const initial = (w.name || '?').charAt(0);
    li.innerHTML = `
      <div class="winner-avatar">${escapeHtml(initial)}</div>
      <div class="winner-info">
        <div class="winner-name">${escapeHtml(w.name)}</div>
        <div class="winner-meta">${w.award ? `<span class="winner-award ${colorMap.get(w.award) || awardColorClass(w.award)}">${escapeHtml(w.award)}</span>` : ''}${w.workNo ? escapeHtml(w.workNo) + ' · ' : ''}${escapeHtml(w.dept || '未分组')} · 第 ${w.round} 轮 · 第 ${w.egg} 号金蛋</div>
      </div>
      <div class="winner-time">${fmtTime(w.wonAt)}</div>`;
    list.appendChild(li);
  });
}

/* ---------- 中央大奖展示 ---------- */
function showReveal(winner) {
  const award = winner.award || (round && round.award) || '';
  $('revealAward').textContent = award
    ? award + (winner.prize ? ' · ' + winner.prize : '') : '';
  $('revealName').textContent = winner.name;
  $('revealDept').textContent = winner.dept || '未分组';
  $('revealMeta').textContent = `${winner.workNo ? '工号 ' + winner.workNo + ' · ' : ''}第 ${winner.round} 轮 · 第 ${winner.egg} 号金蛋`;
  $('reveal').hidden = false;
  const card = $('revealCard');
  card.style.animation = 'none';
  void card.offsetWidth;
  card.style.animation = '';
  clearTimeout(revealTimer);
  revealTimer = setTimeout(hideReveal, 3000);
}
function hideReveal() {
  $('reveal').hidden = true;
}
$('reveal').addEventListener('click', hideReveal);

/* ---------- 音效（Web Audio 实时合成） ---------- */
let audioCtx = null;
function getAudioCtx() {
  if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  if (audioCtx.state === 'suspended') audioCtx.resume();
  return audioCtx;
}
function playSmashSound() {
  try {
    const base = $('smashSfx');
    // 每次砸蛋克隆一份，支持连续砸蛋时音效重叠播放
    const sfx = base.cloneNode();
    sfx.volume = 0.8;
    const p = sfx.play();
    if (p && p.catch) p.catch((e) => console.warn('砸蛋音效播放失败：', e));
  } catch (e) {
    console.warn('砸蛋音效不可用：', e);
  }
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
  } catch (e) {
    console.warn('抽取音效不可用：', e);
  }
}

/* ---------- 视觉特效 ---------- */
function showHammerHit(x, y) {
  const el = document.createElement('div');
  el.className = 'hammer-hit';
  el.style.left = x + 'px';
  el.style.top = y + 'px';
  el.innerHTML = HAMMER_SVG;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 420);
}
function burstConfetti(slot) {
  const rect = slot.getBoundingClientRect();
  const x = rect.left + rect.width / 2;
  const y = rect.top + rect.height / 2;
  const colors = ['#ffd166', '#ff6b6b', '#6be3a5', '#8ecae6', '#fff0ad', '#ff9f68'];
  const layer = $('confettiLayer');
  for (let i = 0; i < 26; i++) {
    const c = document.createElement('span');
    c.className = 'confetti';
    c.style.left = x + 'px';
    c.style.top = y + 'px';
    c.style.background = colors[i % colors.length];
    c.style.setProperty('--cx', `${(Math.random() - 0.5) * 280}px`);
    c.style.setProperty('--cy', `${70 + Math.random() * 260}px`);
    c.style.setProperty('--cr', `${(Math.random() - 0.5) * 900}deg`);
    c.style.animationDelay = `${Math.random() * 0.12}s`;
    layer.appendChild(c);
    setTimeout(() => c.remove(), 1500);
  }
}

/* ---------- 抽奖核心 ---------- */
async function onDraw() {
  // 抽取人数只由奖项设置决定，顶栏仅作只读展示
  const count = Math.max(1, Math.min(60, Number(currentAward && currentAward.count) || 1));
  $('btnDraw').dataset.busy = '1';
  updateActionButtons();
  hideReveal();
  const startedAt = Date.now();
  $('drawTitle').textContent = '幸 运 抽 取 中';
  $('drawSub').textContent = `第 ${(round ? round.roundNo : 0) + 1} 轮 · ${count} 个金蛋即将揭晓`;
  $('drawOverlay').hidden = false;
  $('eggGrid').innerHTML = '';
  $('eggGrid').classList.add('busy');
  $('emptyState').hidden = true;
  $('stageCount').textContent = '抽取中…';
  playDrawSound();
  try {
    const data = await post('/api/draw', {
      count,
      award: currentAward ? currentAward.name : '',
    });
    const wait = Math.max(0, 750 - (Date.now() - startedAt));
    if (wait) await new Promise((r) => setTimeout(r, wait));
    round = data.round;
    participants = data.people;
    if (data.remaining != null) eligibleLeft = data.remaining;
    renderEggs(true);   // 金蛋依次弹出
    renderStats();
    toast(`第 ${round.roundNo} 轮抽出 ${participants.length} 位幸运儿，开始砸蛋！`);
  } catch (e) {
    console.error(e);
    toast('抽取失败：' + e.message);
    await loadState().catch(() => {});
  } finally {
    $('drawOverlay').hidden = true;
    delete $('btnDraw').dataset.busy;
    updateActionButtons();
    setTimeout(() => $('eggGrid').classList.remove('busy'), count * 70 + 650);
  }
}

async function onEggClick(e) {
  const slot = e.currentTarget;
  const idx = Number(slot.dataset.index);
  if (!round || round.smashed[idx] || slot.classList.contains('shaking')) return;

  slot.classList.add('shaking');
  showHammerHit(e.clientX, e.clientY);
  playSmashSound();

  try {
    const data = await post('/api/smash', {
      index: idx,
      award: currentAward ? currentAward.name : '',
    });
    round.smashed = data.smashed;
    const winner = data.winner;

    setTimeout(() => {
      slot.classList.remove('shaking');
      slot.classList.add('smashed');
      burstConfetti(slot);
      const badge = slot.querySelector('.egg-badge');
      const status = slot.querySelector('.egg-status');
      if (badge) badge.textContent = '已中奖';
      if (status) status.textContent = '🎉 已中奖';
      slot.removeEventListener('click', onEggClick);
      showReveal(winner);   // 页面中央大字展示
    }, 280);

    winners = (await api('/api/winners')).winners;
    renderWinners();
    renderStats();
    if (winner.award) {
      awardProgress[winner.award] = Number(awardProgress[winner.award] || 0) + 1;
    }
    renderAwardBar();
    $('stageCount').textContent = `${round.smashed.filter(Boolean).length} / ${round.assigned.length}`;
  } catch (err) {
    slot.classList.remove('shaking');
    console.error(err);
    toast('砸蛋失败：' + err.message);
  }
}

async function onSmashAll() {
  const pendingCount = round && round.assigned && round.smashed
    ? round.smashed.filter((v) => !v).length : 0;
  if (!pendingCount) return;
  const ok = await askConfirm('一键全砸', `将砸开当前轮剩余 ${pendingCount} 个金蛋，全部计入中奖名单。确定继续吗？`);
  if (!ok) return;

  $('btnSmashAll').dataset.busy = '1';
  $('btnDraw').dataset.busy = '1';
  updateActionButtons();
  try {
    const data = await post('/api/smash/all', {
      award: currentAward ? currentAward.name : '',
    });
    // 连续播放有限次音效，模拟逐个砸开，避免几十份音频同时播放造成杂音
    for (let k = 0; k < Math.min(data.winners.length, 6); k++) {
      setTimeout(playSmashSound, k * 110);
    }
    round.smashed = data.smashed;
    winners = (await api('/api/winners')).winners;
    data.winners.forEach((w) => {
      if (w.award) awardProgress[w.award] = Number(awardProgress[w.award] || 0) + 1;
    });
    document.querySelectorAll('.egg-slot').forEach((slot, i) => {
      if (slot.classList.contains('smashed') || round.smashed[i] === false) return;
      slot.classList.remove('shaking');
      slot.classList.add('smashed');
      const badge = slot.querySelector('.egg-badge');
      const status = slot.querySelector('.egg-status');
      if (badge) badge.textContent = '已中奖';
      if (status) status.textContent = '🎉 已中奖';
      slot.removeEventListener('click', onEggClick);
      if (i < 12) burstConfetti(slot);
    });
    renderWinners();
    renderStats();
    renderAwardBar();
    $('stageCount').textContent = `${round.smashed.filter(Boolean).length} / ${round.assigned.length}`;
    hideReveal();
    toast(`已砸开 ${data.winners.length} 个金蛋，中奖名单已更新`);
  } catch (err) {
    console.error(err);
    toast('一键全砸失败：' + err.message);
    await loadState().catch(() => {});
  } finally {
    delete $('btnSmashAll').dataset.busy;
    delete $('btnDraw').dataset.busy;
    updateActionButtons();
  }
}

/* ---------- 奖项设置 ---------- */
function awardRowHtml(a, idx) {
  const checked = currentAward && a.name === currentAward.name ? ' checked' : '';
  const done = Number(awardProgress[a.name] || 0);
  const target = Number(a.count) || 1;
  const doneCls = done >= target ? ' done' : '';
  return `<div class="award-row">
    <input type="radio" name="currentAward" class="award-current-radio" title="设为当前奖项"${checked} />
    <input class="award-name-input" value="${escapeHtml(a.name)}" placeholder="如：特等奖" />
    <input class="award-prize-input" value="${escapeHtml(a.prize || '')}" placeholder="如：iPhone 16 Pro" />
    <input class="award-count-input" type="number" min="1" max="60" value="${target}" />
    <span class="award-progress-cell${doneCls}">${done}/${target}</span>
    <button class="award-del" type="button" title="删除该奖项">×</button>
  </div>`;
}
function renderAwardRows() {
  $('awardsRows').innerHTML = awards.map(awardRowHtml).join('');
}
async function openAwards() {
  const data = await api('/api/awards');
  awards = data.awards || [];
  currentAward = data.current || null;
  renderAwardRows();
  $('awardsModal').hidden = false;
}
function collectAwards() {
  const rows = Array.from($('awardsRows').children);
  const list = rows.map((row) => ({
    name: row.querySelector('.award-name-input').value.trim(),
    prize: row.querySelector('.award-prize-input').value.trim(),
    count: parseInt(row.querySelector('.award-count-input').value, 10) || 1,
  })).filter((a) => a.name);
  const checkedRow = rows.find((row) => row.querySelector('.award-current-radio').checked);
  const checkedName = checkedRow ? checkedRow.querySelector('.award-name-input').value.trim() : '';
  return {
    awards: list,
    current: checkedName && list.some((a) => a.name === checkedName) ? checkedName : (list[0] || {}).name || '',
  };
}

/* ---------- 名单管理 ---------- */
function parseRoster(text) {
  const lines = text.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  const seen = new Set();
  const list = [];
  lines.forEach((line) => {
    const parts = line.split(/[,，\t]+|\s{2,}/).map((s) => s.trim()).filter(Boolean);
    let workNo = '';
    let name = '';
    let dept = '未分组';
    if (parts.length >= 3) {
      // 工号,姓名,部门
      workNo = parts[0]; name = parts[1]; dept = parts[2] || '未分组';
    } else {
      // 兼容旧格式：姓名,部门
      name = parts[0] || ''; dept = parts[1] || '未分组';
    }
    if (/^(工号|员工工号|编号|no\.?|id|employee\s*id)$/i.test(workNo)) return;
    if (/^(姓名|名字|name|员工姓名)$/i.test(name)) return;
    if (!name && !workNo) return;
    if (!name) name = workNo;
    const key = workNo || ('N:' + name + '|' + dept);
    if (seen.has(key)) return;
    seen.add(key);
    list.push({ workNo, name, dept });
  });
  return list;
}
function updateRosterPreview() {
  const list = parseRoster($('rosterText').value);
  $('rosterPreview').textContent = list.length
    ? `已解析 ${list.length} 人，例如：${list.slice(0, 3).map((p) => `${p.workNo ? p.workNo + ' ' : ''}${p.name}（${p.dept}）`).join('、')}${list.length > 3 ? ' …' : ''}`
    : '';
}
async function openRoster() {
  const state = await api('/api/state');
  $('rosterCount').textContent = state.total;
  $('rosterPreview').textContent = '';
  $('rosterModal').hidden = false;
  try {
    const files = await api('/api/local-files');
    $('localFileInfo').textContent = `中奖 ${files.winners} 人 · 日志 ${files.logLines} 条`;
  } catch (e) {
    $('localFileInfo').textContent = '';
  }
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
$('btnAwards').addEventListener('click', () => openAwards().catch((e) => toast(e.message)));
$('btnAddAward').addEventListener('click', () => {
  $('awardsRows').insertAdjacentHTML('beforeend', awardRowHtml({ name: '', prize: '', count: 1 }));
  const rows = $('awardsRows').children;
  rows[rows.length - 1].querySelector('.award-name-input').focus();
});
$('awardsRows').addEventListener('click', (e) => {
  if (!e.target.classList.contains('award-del')) return;
  e.target.closest('.award-row').remove();
  if (!$('awardsRows').children.length) {
    $('awardsRows').insertAdjacentHTML('beforeend', awardRowHtml({ name: '', prize: '', count: 1 }));
  }
});
$('btnSaveAwards').addEventListener('click', async () => {
  const payload = collectAwards();
  if (!payload.awards.length) { toast('请至少填写一个奖项名称'); return; }
  try {
    const data = await post('/api/awards/save', payload);
    awards = data.awards;
    currentAward = { name: data.current };
    await loadState();
    $('awardsModal').hidden = true;
    // 切换了当前奖项：本轮金蛋已由后端清空，中央展示也一并收起，回到「开始新一轮」状态
    if (data.roundCleared) {
      clearTimeout(revealTimer);
      hideReveal();
      toast(`已切换到「${data.current}」，请点击「开始新一轮」抽取`);
    } else {
      toast(`奖项设置已保存，当前奖项：${data.current}`);
    }
  } catch (err) {
    toast('保存失败：' + err.message);
  }
});
$('btnRoster').addEventListener('click', () => openRoster().catch((e) => toast(e.message)));
$('bannerImport').addEventListener('click', () => openRoster().catch((e) => toast(e.message)));
$('rosterText').addEventListener('input', updateRosterPreview);
$('rosterFile').addEventListener('change', async (e) => {
  const file = e.target.files && e.target.files[0];
  if (!file) return;
  try {
    $('rosterText').value = await file.text();
    updateRosterPreview();
  } catch (err) {
    toast('读取文件失败：' + err.message);
  }
});
$('btnImportRoster').addEventListener('click', async () => {
  const text = $('rosterText').value.trim();
  if (!text) { toast('请先粘贴名单或上传文件'); return; }
  const list = parseRoster(text);
  if (!list.length) { toast('未解析到有效人员'); return; }
  const ok = await askConfirm('导入名单', '将覆盖数据库中现有名单，并清空全部中奖记录与当前轮次。确定继续吗？');
  if (!ok) return;
  try {
    const data = await post('/api/roster/import', { people: list });
    await loadState();
    $('rosterModal').hidden = true;
    $('rosterText').value = '';
    $('rosterFile').value = '';
    toast(`已导入 ${data.count} 人，可以开始抽奖`);
  } catch (err) {
    toast('导入失败：' + err.message);
  }
});
$('btnDemoRoster').addEventListener('click', async () => {
  const ok = await askConfirm('生成演示名单', '将生成 2000 人演示名单，并覆盖现有名单、中奖记录和当前轮次。确定继续吗？');
  if (!ok) return;
  try {
    await post('/api/roster/demo');
    await loadState();
    $('rosterModal').hidden = true;
    toast('已生成 2000 人演示名单');
  } catch (err) {
    toast('生成失败：' + err.message);
  }
});
$('btnClear').addEventListener('click', async () => {
  if (!winners.length && !round) { toast('当前没有中奖记录'); return; }
  const ok = await askConfirm('清空中奖记录', `将清空 ${winners.length} 条中奖记录与当前轮次，所有人重新进入抽奖池。人员名单保留。确定继续吗？`);
  if (!ok) return;
  try {
    await post('/api/clear');
    await loadState();
    toast('已清空，所有人重新进入抽奖池');
  } catch (err) {
    toast('清空失败：' + err.message);
  }
});
/* ---------- 背景音乐（默认不播放，点击后播放 / 暂停） ---------- */
const bgm = $('bgm');
bgm.volume = 0.25;
function setMusicUI(playing) {
  const label = playing ? '暂停音乐' : '播放音乐';
  $('btnMusic').classList.toggle('playing', playing);
  $('btnMusic').setAttribute('aria-pressed', String(playing));
  $('btnMusic').setAttribute('aria-label', label);
  $('btnMusic').title = label;
  $('musicIcon').textContent = playing ? '♪' : '♫';
  $('musicText').textContent = label;
}
bgm.addEventListener('play', () => setMusicUI(true));
bgm.addEventListener('pause', () => setMusicUI(false));
bgm.addEventListener('error', () => toast('音乐文件加载失败，请确认 bingo.mp3 存在'));
$('btnMusic').addEventListener('click', async () => {
  if (!bgm.paused) { bgm.pause(); return; }
  try {
    await bgm.play();
  } catch (e) {
    toast('音乐播放失败：' + e.message);
  }
});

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
    $('rosterModal').hidden = true;
    $('awardsModal').hidden = true;
    if (confirmResolver) resolveConfirm(false);
  }
});

/* ---------- 初始化 ---------- */
async function init() {
  try {
    await loadState();
    if (Number($('statTotal').textContent || 0) === 0) {
      await post('/api/roster/demo');
      await loadState();
    }
  } catch (err) {
    console.error(err);
    toast(err.message);
  }
}
init();
