/**
 * 飞牛OS 对讲机 —— 前端主逻辑
 *
 * 通信模型：WebSocket 长连接 + 半双工 PTT。
 *   按住按钮 -> 申请发言权 -> 服务端授权 -> 持续发送 80ms PCM 帧 -> 松开释放
 *   其它成员：服务端广播音频帧 -> 抖动缓冲排队播放
 */

(function () {
  'use strict';

// 普通脚本加载（非 ES module）：HBuilderX 打包的 App 用 file:// 打开页面时，
// type="module" 会被 CORS 拒绝，因此改为由 audio-capture.js / audio-player.js
// 挂到 window 上再取。
const AudioCapture = window.AudioCapture;
const AudioPlayer = window.AudioPlayer;

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

const STORAGE_KEY = 'fnos-walkie:prefs';
const AVATAR_COLORS = ['#2ee6a8', '#4ea8ff', '#ffb020', '#ff7a9c', '#9b8cff', '#4ed3d3', '#ff9f5a', '#8fd14f'];

const state = {
  ws: null,
  connected: false,
  connectPromise: null,
  manualClose: false,
  reconnectAttempt: 0,
  reconnectTimer: null,
  pongTimer: null,
  reconnecting: false,
  pingTimer: null,

  room: null,
  you: null,
  members: [],
  talker: null,
  sampleRate: 16000,
  frameSize: 1280,
  pin: '',
  pendingJoin: null,
  seq: 0,

  ptt: { pressed: false, granted: false },
  tab: 'members',
  prefs: { name: '', volume: 1, vibrate: true, wakeLock: true },
  wakeLock: null,
  config: { requirePin: false, adminRequired: false },
  manageRoom: null,
};

/* ------------------------------------------------------------------ 偏好 */

function loadPrefs() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) Object.assign(state.prefs, JSON.parse(raw));
  } catch (_) { /* ignore */ }
  $('#nameInput').value = state.prefs.name || '';
  $('#volumeRange').value = String(Math.round(state.prefs.volume * 100));
  $('#vibrateToggle').checked = !!state.prefs.vibrate;
  $('#wakeLockToggle').checked = !!state.prefs.wakeLock;
  player.setVolume(state.prefs.volume);
}

function savePrefs() {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state.prefs)); } catch (_) { /* ignore */ }
}

/* ------------------------------------------------------------------ 工具 */

let toastTimer = null;
function toast(text, ms = 2200) {
  const el = $('#toast');
  el.textContent = text;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), ms);
}

function vibrate(ms) {
  if (!state.prefs.vibrate) return;
  if (navigator.vibrate) { try { navigator.vibrate(ms); } catch (_) { /* ignore */ } }
}

function avatarColor(name) {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
  return AVATAR_COLORS[h % AVATAR_COLORS.length];
}

function initial(name) {
  return (name || '?').trim().slice(0, 1).toUpperCase();
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

/* ------------------------------------------------------------------ 连接 */

/* ------------------------------------------------------------------ 服务器地址（App 内可配置） */

const SERVER_KEY = 'fnos-walkie:server';

/** localStorage 在部分 App 壳里被禁用（DOM Storage 关闭 / opaque origin），用内存兜底保证本次会话可用 */
let memoryBase = '';

/* ------------------------------------------------------------------ 频道口令记忆 */

const PIN_KEY = 'fnos-walkie:pin:';

function getSavedPin(roomId) {
  if (!roomId) return '';
  try { return localStorage.getItem(PIN_KEY + roomId) || ''; } catch (_) { return ''; }
}

function savePin(roomId, pin) {
  if (!roomId) return;
  try {
    if (pin) localStorage.setItem(PIN_KEY + roomId, pin);
    else localStorage.removeItem(PIN_KEY + roomId);
  } catch (_) { /* 存储不可用时只是不记忆，不影响进房 */ }
}

function normalizeBase(raw) {
  let s = String(raw || '').trim();
  if (!s) return '';
  if (!/^https?:\/\//i.test(s)) s = 'http://' + s;
  return s.replace(/\/+$/, '');
}

/**
 * 优先用本机保存的地址；浏览器里回退到当前页面地址；file:// 下返回空（需手动配置）。
 */
function getServerBase() {
  try {
    const saved = localStorage.getItem(SERVER_KEY);
    if (saved) return normalizeBase(saved);
  } catch (_) { /* ignore */ }
  if (memoryBase) return memoryBase;
  const origin = location.origin;
  if (origin && origin !== 'null' && /^https?:\/\//i.test(origin)) return origin;
  return '';
}

function apiUrl(path) {
  const base = getServerBase();
  return (base || '') + '/' + String(path).replace(/^\/+/, '');
}

function wsUrl() {
  const base = getServerBase();
  if (base) return base.replace(/^http/i, 'ws') + '/ws';
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  if (!location.host) return '';   // file:// 下 host 为空，拼不出可用地址
  return proto + '//' + location.host + '/ws';
}

function isFileContext() {
  return location.protocol === 'file:' || location.origin === 'null';
}

function updateConnUI() {
  const pill = $('#serverState');
  const inChannel = !!state.room;
  const retry = $('#reconnectBtn');
  if (state.connected) {
    pill.textContent = '已连接';
    pill.className = 'pill pill-on';
    if (inChannel) $('#connState').textContent = '已连接';
    if (retry) retry.classList.remove('offline');
  } else {
    pill.textContent = '未连接';
    pill.className = 'pill pill-off';
    if (inChannel) $('#connState').textContent = '重连中…';
    if (retry && inChannel) retry.classList.add('offline');
  }
  if (retry && !state.reconnecting) retry.textContent = '重连';
}

function ensureConnected() {
  if (state.ws && state.ws.readyState === 1) return Promise.resolve();
  if (state.connectPromise) return state.connectPromise;

  state.connectPromise = new Promise((resolve, reject) => {
    let settled = false;
    let ws;
    const target = wsUrl();
    if (!target) {
      state.connectPromise = null;
      reject(new Error('未配置服务器地址'));
      return;
    }
    try {
      ws = new WebSocket(target);
    } catch (err) {
      state.connectPromise = null;
      reject(err);
      return;
    }
    ws.binaryType = 'arraybuffer';

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      state.connectPromise = null;
      try { ws.close(); } catch (_) { /* ignore */ }
      reject(new Error('连接服务器超时'));
    }, 8000);

    ws.onopen = () => {
      clearTimeout(timer);
      settled = true;
      state.ws = ws;
      state.connected = true;
      state.connectPromise = null;
      state.reconnectAttempt = 0;
      updateConnUI();
      startPing();
      resolve();
    };

    ws.onmessage = (event) => {
      if (typeof event.data === 'string') {
        handleControl(event.data);
      } else if (event.data instanceof ArrayBuffer) {
        if (state.talker) player.play(event.data);
      }
    };

    ws.onerror = () => { /* onclose 统一处理 */ };

    ws.onclose = () => {
      clearTimeout(timer);
      state.connected = false;
      state.ws = null;
      stopPing();
      if (!settled) {
        settled = true;
        state.connectPromise = null;
        updateConnUI();
        reject(new Error('无法连接服务器'));
        return;
      }
      updateConnUI();
      player.flush();
      if (!state.manualClose && !ws.__manual) scheduleReconnect();
    };
  });

  return state.connectPromise;
}

function scheduleReconnect() {
  if (state.reconnectTimer || state.manualClose || !state.room) return;
  const delay = Math.min(1000 * Math.pow(1.6, state.reconnectAttempt), 15000);
  state.reconnectAttempt++;
  state.reconnectTimer = setTimeout(async () => {
    state.reconnectTimer = null;
    if (!state.room || state.manualClose) return;
    try {
      await ensureConnected();
      send({ t: 'join', room: state.room.id, name: state.prefs.name, pin: state.pin });
    } catch (_) {
      scheduleReconnect();
    }
  }, delay);
}

/** 手动重新连接：打断退避等待，立即重建连接并重新加入当前频道 */
async function reconnectNow() {
  if (!state.room || state.reconnecting) return;
  const btn = $('#reconnectBtn');
  state.reconnecting = true;
  if (state.reconnectTimer) { clearTimeout(state.reconnectTimer); state.reconnectTimer = null; }
  state.reconnectAttempt = 0;
  if (btn) { btn.disabled = true; btn.textContent = '重连中…'; }

  // 主动关闭旧连接，标记 __manual 避免 onclose 再排一次自动重连
  const old = state.ws;
  state.ws = null;
  state.connected = false;
  stopPing();
  if (old) {
    old.__manual = true;
    try { old.close(); } catch (_) { /* ignore */ }
  }
  player.flush();
  updateConnUI();

  try {
    await ensureConnected();
    send({ t: 'join', room: state.room.id, name: state.prefs.name, pin: state.pin });
    toast('已重新连接');
  } catch (err) {
    toast((err && err.message) || '重连失败');
    scheduleReconnect();      // 失败后交回自动重连继续退避重试
  } finally {
    state.reconnecting = false;
    if (btn) btn.disabled = false;
    updateConnUI();
  }
}

function startPing() {
  stopPing();
  // 每 20s 心跳一次；10s 内收不到 pong 说明连接已死（切网、NAT 超时后常见，
  // 此时 readyState 仍是 OPEN，不会自己触发 onclose），主动关闭以走重连流程
  state.pingTimer = setInterval(() => {
    if (!state.ws || state.ws.readyState !== 1) return;
    send({ t: 'ping' });
    if (state.pongTimer) clearTimeout(state.pongTimer);
    state.pongTimer = setTimeout(() => {
      state.pongTimer = null;
      if (state.ws && state.ws.readyState === 1) {
        try { state.ws.close(); } catch (_) { /* ignore */ }
      }
    }, 10000);
  }, 20000);
}

function stopPing() {
  if (state.pingTimer) { clearInterval(state.pingTimer); state.pingTimer = null; }
  if (state.pongTimer) { clearTimeout(state.pongTimer); state.pongTimer = null; }
}

function send(obj) {
  if (state.ws && state.ws.readyState === 1) {
    try { state.ws.send(JSON.stringify(obj)); } catch (_) { /* ignore */ }
  }
}

/* ------------------------------------------------------------------ 服务端消息 */

function handleControl(raw) {
  let msg;
  try { msg = JSON.parse(raw); } catch (_) { return; }

  switch (msg.t) {
    case 'hello':
      state.sampleRate = msg.sampleRate || 16000;
      state.frameSize = msg.frameSize || 1280;
      player.sampleRate = state.sampleRate;
      $('#aboutText').textContent = '飞牛OS 对讲机 v' + (msg.version || '1.0.0');
      break;

    case 'joined':
      state.room = msg.room;
      state.you = msg.you;
      state.members = msg.members || [];
      state.talker = msg.talker ? findMember(msg.talker) : null;
      state.pendingJoin = null;
      state.prefs.name = msg.you.name;
      savePrefs();
      switchScreen('channel');
      renderChannelHead();
      renderMembers();
      renderTalker();
      updateConnUI();
      requestWakeLock();
      break;

    case 'peers':
      state.members = msg.members || [];
      if (state.talker && !state.members.some((m) => m.id === state.talker.id)) state.talker = null;
      renderMembers();
      renderTalker();
      break;

    case 'talker':
      state.talker = { id: msg.id, name: msg.name };
      player.flush();
      renderTalker();
      renderMembers();
      break;

    case 'talker_end':
      if (!state.talker || state.talker.id === msg.id) state.talker = null;
      renderTalker();
      renderMembers();
      break;

    case 'ptt_granted':
      if (!state.ptt.pressed) { send({ t: 'ptt_stop' }); break; }
      state.ptt.granted = true;
      capture.start();
      setPttVisual('talking');
      vibrate(20);
      break;

    case 'ptt_denied':
      state.ptt.pressed = false;
      state.ptt.granted = false;
      setPttVisual('busy');
      toast((msg.by ? msg.by + ' 正在讲话' : '频道正忙') + '，请稍候');
      vibrate([12, 60, 12]);
      setTimeout(() => { if (!state.ptt.pressed) setPttVisual('idle'); }, 1300);
      break;

    case 'msg':
      appendChat(msg, msg.from && state.you && msg.from.id === state.you.id);
      break;

    case 'sys':
      appendSys(msg.text);
      showSysBanner(msg);
      break;

    case 'error': {
      // 加入失败只提示，不断开连接：连接本身正常，用户可继续用同一连接重试
      const failed = msg.msg || '';
      toast(failed || '操作失败');
      state.pendingJoin = null;
      // 记错的口令不能一直留着，否则每次点卡片都直接失败、连重输的机会都没有
      if (state.lastJoinRoomId && /口令|不存在|人数已满/.test(failed)) {
        savePin(state.lastJoinRoomId, '');
        state.lastJoinRoomId = '';
      }
      // 重连后重新鉴权失败（如口令已被管理员修改）：退回大厅，避免停在失效界面
      if (state.room && /口令|不存在|人数已满/.test(failed)) leaveChannel(true);
      break;
    }

    case 'pong':
      if (state.pongTimer) { clearTimeout(state.pongTimer); state.pongTimer = null; }
      break;

    default:
      break;
  }
}

function findMember(id) {
  const m = state.members.find((x) => x.id === id);
  return m ? { id: m.id, name: m.name } : null;
}

/* ------------------------------------------------------------------ 大厅 */

async function fetchRooms() {
  const list = $('#roomList');
  try {
    const res = await fetch(apiUrl('api/rooms'), { cache: 'no-store' });
    const data = await res.json();
    renderRooms(data.rooms || []);
  } catch (err) {
    list.innerHTML = '';
    list.appendChild(el('div', 'empty-tip', '无法获取频道列表，请检查服务端是否正常。'));
  }
}

function renderRooms(rooms) {
  const list = $('#roomList');
  list.innerHTML = '';
  if (!rooms.length) {
    list.appendChild(el('div', 'empty-tip', '暂无频道，请联系管理员创建'));
    return;
  }
  for (const room of rooms) {
    const card = el('div', 'room-card');
    card.appendChild(el('div', 'room-avatar', initial(room.name)));
    const info = el('div', 'room-info');
    info.appendChild(el('div', 'room-name', room.name));
    info.appendChild(el('div', 'room-meta', room.online + ' 人在线' + (room.locked ? ' · 需要口令' : '')));
    card.appendChild(info);
    if (room.locked) card.appendChild(el('div', 'room-lock', '🔒'));
    // 本机存有管理密钥的频道（自己创建的）才显示管理入口
    if (getOwnerKey(room.id)) {
      const manage = el('button', 'room-manage', '管理');
      manage.type = 'button';
      manage.addEventListener('click', (event) => {
        event.stopPropagation();
        openManage(room);
      });
      card.appendChild(manage);
    }
    card.addEventListener('click', () => pickRoom(room));
    list.appendChild(card);
  }
}

function pickRoom(room) {
  const name = $('#nameInput').value.trim();
  if (!name) {
    toast('请先填写昵称');
    $('#nameInput').focus();
    return;
  }
  state.prefs.name = name.slice(0, 16);
  savePrefs();

  if (room.locked) {
    // 记住过口令就直接进，不再弹窗
    const saved = getSavedPin(room.id);
    if (saved) { doJoin(room.id, saved); return; }

    state.pendingJoin = { roomId: room.id, roomName: room.name };
    $('#pinTitle').textContent = '「' + room.name + '」需要口令';
    $('#pinInput').value = '';
    const remember = $('#rememberPin');
    if (remember) remember.checked = true;
    $('#pinDialog').classList.remove('hidden');
    setTimeout(() => $('#pinInput').focus(), 60);
    return;
  }
  doJoin(room.id, '');
}

async function doJoin(roomId, pin) {
  try {
    await ensureConnected();
  } catch (err) {
    toast(err.message || '连接失败');
    return;
  }
  state.pin = pin || '';
  state.lastJoinRoomId = roomId;   // 口令被拒时据此清掉记错的口令
  send({ t: 'join', room: roomId, name: state.prefs.name, pin: state.pin });
}

/** 大厅重连：清掉退避计时、丢弃旧连接、重新握手，成功后刷新频道列表 */
async function reconnectLobby() {
  const btn = $('#lobbyReconnect');
  const label = btn ? btn.textContent : '重新连接';
  if (btn) { btn.disabled = true; btn.textContent = '连接中…'; }
  try {
    if (state.reconnectTimer) { clearTimeout(state.reconnectTimer); state.reconnectTimer = null; }
    state.reconnectAttempt = 0;
    const old = state.ws;
    if (old) {
      old.__manual = true;
      try { old.close(); } catch (_) { /* ignore */ }
    }
    state.ws = null;
    state.connected = false;
    await ensureConnected();
    toast('已连接到服务器');
    await fetchRooms();
  } catch (err) {
    toast('连接失败：' + (err && err.message ? err.message : '请检查地址与端口'));
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = label; }
  }
}

/* ------------------------------------------------------------------ 口令强度（与服务端 policy.js 同规则） */

const PIN_MIN = 6;
const PIN_MAX = 32;
const PIN_BLACKLIST = new Set([
  '123456', '1234567', '12345678', '123456789', '1234567890',
  '111111', '000000', '666666', '888888', '999999', '121212',
  '654321', 'abc123', 'abcd1234', 'qwerty', 'qwerty123', 'password',
  'passwd', 'admin', 'admin123', 'root123', 'iloveyou', '520520',
  '1314520', 'woaini', 'woaini1314', 'a123456', 'aa123456', '123123',
  '112233', '123321', '88888888', '66666666', '00000000', '11111111',
  'walkie', 'fnos', 'fnos123', 'duihua', 'duijiangji',
]);

function maxRepeat(str) {
  let best = 1;
  let cur = 1;
  for (let i = 1; i < str.length; i++) {
    cur = str[i] === str[i - 1] ? cur + 1 : 1;
    if (cur > best) best = cur;
  }
  return best;
}

function isSequential(str) {
  if (str.length < 4) return false;
  let up = 1;
  let down = 1;
  for (let i = 1; i < str.length; i++) {
    const diff = str.charCodeAt(i) - str.charCodeAt(i - 1);
    up = diff === 1 ? up + 1 : 1;
    down = diff === -1 ? down + 1 : 1;
    if (up >= 4 || down >= 4) return true;
  }
  return false;
}

/** 本地预校验，规则与服务端 policy.js 对齐，避免提交后才被拒 */
function checkPinLocal(raw) {
  const pin = String(raw || '').trim();
  if (!pin) return { ok: false, level: 'weak', reason: '请设置口令' };
  if (pin.length < PIN_MIN) return { ok: false, level: 'weak', reason: '口令至少 ' + PIN_MIN + ' 位' };
  if (pin.length > PIN_MAX) return { ok: false, level: 'weak', reason: '口令最多 ' + PIN_MAX + ' 位' };
  if (!/^[A-Za-z0-9._-]+$/.test(pin)) return { ok: false, level: 'weak', reason: '只能使用字母、数字和 . _ -' };
  if (PIN_BLACKLIST.has(pin.toLowerCase())) return { ok: false, level: 'weak', reason: '这个口令太常见，容易被猜到' };
  if (maxRepeat(pin) >= 4) return { ok: false, level: 'weak', reason: '不要使用重复字符（如 111111）' };
  if (isSequential(pin)) return { ok: false, level: 'weak', reason: '不要使用连续序列（如 123456）' };

  let kinds = 0;
  if (/[a-z]/.test(pin)) kinds++;
  if (/[A-Z]/.test(pin)) kinds++;
  if (/[0-9]/.test(pin)) kinds++;
  if (/[._-]/.test(pin)) kinds++;
  const score = pin.length + kinds * 3;

  let level = 'medium';
  if (score >= 18) level = 'strong';
  else if (score <= 10) level = 'weak';
  if (level === 'weak' && pin.length < 8) {
    return { ok: false, level: 'weak', reason: '口令太短，建议至少 8 位' };
  }
  return { ok: true, level };
}

/* 建房表单已在 1.6.13 移除，原 renderStrength（口令强度提示）随之删除 */

/* ------------------------------------------------------------------ 管理密钥与频道管理 */

const OWNER_PREFIX = 'fnos-walkie:owner:';

function saveOwnerKey(roomId, key) {
  try { localStorage.setItem(OWNER_PREFIX + roomId, key); } catch (_) { /* ignore */ }
}

function getOwnerKey(roomId) {
  try { return localStorage.getItem(OWNER_PREFIX + roomId) || ''; } catch (_) { return ''; }
}

function removeOwnerKey(roomId) {
  try { localStorage.removeItem(OWNER_PREFIX + roomId); } catch (_) { /* ignore */ }
}

function openManage(room) {
  state.manageRoom = room;
  $('#manageTitle').textContent = '管理「' + room.name + '」';
  $('#ownerKeyInput').value = getOwnerKey(room.id);
  $('#managePinInput').value = '';
  $('#manageDelete').classList.toggle('hidden', !!room.builtin);
  $('#roomManageDialog').classList.remove('hidden');
}

async function manageSavePin() {
  const room = state.manageRoom;
  if (!room) return;
  const ownerKey = $('#ownerKeyInput').value.trim();
  const pin = $('#managePinInput').value.trim();
  if (!ownerKey) { toast('请填写管理密钥'); return; }
  const verdict = checkPinLocal(pin);
  if (!verdict.ok) { toast(verdict.reason); return; }

  try {
    const res = await fetch(apiUrl('api/rooms/' + encodeURIComponent(room.id) + '/pin'), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ownerKey, pin }),
    });
    const data = await res.json();
    if (!data.ok) { toast(data.error || '修改失败'); return; }
    saveOwnerKey(room.id, ownerKey);
    toast('口令已更新，旧口令立即失效');
    $('#roomManageDialog').classList.add('hidden');
    await fetchRooms();
  } catch (err) {
    toast('修改失败：' + err.message);
  }
}

async function manageDelete() {
  const room = state.manageRoom;
  if (!room) return;
  const ownerKey = $('#ownerKeyInput').value.trim();
  if (!ownerKey) { toast('请填写管理密钥'); return; }
  if (!window.confirm('确定删除频道「' + room.name + '」？此操作不可恢复。')) return;

  try {
    const res = await fetch(apiUrl('api/rooms/' + encodeURIComponent(room.id)), {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ownerKey }),
    });
    const data = await res.json();
    if (!data.ok) { toast(data.error || '删除失败'); return; }
    removeOwnerKey(room.id);
    toast('频道已删除');
    $('#roomManageDialog').classList.add('hidden');
    await fetchRooms();
  } catch (err) {
    toast('删除失败：' + err.message);
  }
}

async function fetchConfig() {
  try {
    const res = await fetch(apiUrl('api/config'), { cache: 'no-store' });
    const data = await res.json();
    state.config.requirePin = !!data.requirePin;
    // 前端不再提供建房入口：adminRequired / requirePin 只留在 state.config 里备用
  } catch (_) { /* 配置读取失败不影响基本使用 */ }
}

/* ------------------------------------------------------------------ 服务器地址保存与本机自检 */

/** 读设置弹窗里当前填的地址（弹窗没打开或为空时返回空串） */
function readBaseFromInput() {
  const el = $('#serverUrlInput');
  if (!el) return '';
  const dlg = $('#settingsDialog');
  if (dlg && dlg.classList.contains('hidden')) return '';
  return normalizeBase(el.value);
}

/** 存地址：写不进 localStorage 就退回内存，返回是否持久化成功 */
function saveBaseToStore(base) {
  memoryBase = base;
  try {
    if (base) localStorage.setItem(SERVER_KEY, base);
    else localStorage.removeItem(SERVER_KEY);
    return localStorage.getItem(SERVER_KEY) === (base || null) || !base;
  } catch (_) {
    return false;
  }
}

async function applyServerBase() {
  const base = normalizeBase($('#serverUrlInput').value);
  const persisted = saveBaseToStore(base);

  // 断开旧连接：打 __manual 标记，避免 onclose 又去重连上一个地址
  const old = state.ws;
  state.manualClose = true;
  if (old) {
    old.__manual = true;
    try { old.close(); } catch (_) { /* ignore */ }
  }
  state.ws = null;
  state.connected = false;
  state.manualClose = false;
  state.reconnectAttempt = 0;

  if (!base) {
    toast('已清空服务器地址');
    fetchConfig();
    fetchRooms();
    return;
  }

  if (persisted) {
    toast('已保存，正在连接 ' + base);
  } else {
    toast('已生效，但本机无法持久保存地址（重开 App 需重填）');
  }
  fetchConfig();
  fetchRooms();
  ensureConnected().catch((err) => {
    toast('连接失败：' + (err && err.message ? err.message : '请检查地址与端口'));
  });
}

/** 一键自检：把“能不能用”的每个前提都显示出来，App 里尤其有用 */
async function runSelfCheck() {
  const out = $('#selfCheckOut');
  const lines = [];
  lines.push('安全上下文   : ' + (window.isSecureContext ? '是 ✓' : '否（网页端录音需要 HTTPS，App 内不需要）'));
  lines.push('录音接口     : ' + (navigator.mediaDevices && navigator.mediaDevices.getUserMedia ? '可用 ✓' : '不可用 ✗'));
  lines.push('AudioWorklet : ' + (window.AudioWorkletNode && (window.AudioContext || window.webkitAudioContext) ? '支持 ✓' : '不支持 ✗'));
  lines.push('页面协议     : ' + location.protocol);
  const typed = readBaseFromInput();
  const savedBase = getServerBase();
  const base = typed || savedBase;
  const unsaved = typed && normalizeBase(savedBase) !== typed;
  lines.push('服务器地址   : ' + (base || '(未配置)') + (unsaved ? '  ← 未保存' : ''));

  out.textContent = lines.join('\n');
  out.classList.remove('hidden');

  if (!base) {
    out.textContent += '\n\n请先填写服务器地址并保存';
    return;
  }

  const url = wsUrl();
  out.textContent += '\n\n正在连接 ' + url + ' …';

  await new Promise((resolve) => {
    let done = false;
    const finish = (msg) => {
      if (done) return;
      done = true;
      out.textContent += '\n' + msg;
      resolve();
    };
    let probe;
    try {
      probe = new WebSocket(url);
    } catch (err) {
      finish('WebSocket    : 地址无效');
      return;
    }
    const timer = setTimeout(() => {
      try { probe.close(); } catch (_) { /* ignore */ }
      finish('WebSocket    : 连接超时（检查端口映射/防火墙）');
    }, 5000);
    probe.onopen = () => {
      clearTimeout(timer);
      finish('WebSocket    : 连接成功 ✓');
      try { probe.close(); } catch (_) { /* ignore */ }
    };
    probe.onerror = () => {
      clearTimeout(timer);
      finish('WebSocket    : 连接失败（服务端未启动或地址不对）');
    };
  });
}

/* ------------------------------------------------------------------ 频道内渲染 */

function switchScreen(name) {
  $('#lobby').classList.toggle('hidden', name !== 'lobby');
  $('#channel').classList.toggle('hidden', name !== 'channel');
  $('#floatPtt').classList.toggle('hidden', name !== 'channel');
  if (name === 'lobby') {
    fetchRooms();
  }
}

/* ------------------------------------------------------------------ 页面内浮动 PTT 球 */

const FLOAT_POS_KEY = 'fnos-walkie:floatPos';
let floatDrag = null;

function applyFloatPos(x, y) {
  const btn = $('#floatPtt');
  const maxX = window.innerWidth - btn.offsetWidth - 8;
  const maxY = window.innerHeight - btn.offsetHeight - 8;
  btn.style.left = Math.max(8, Math.min(maxX, x)) + 'px';
  btn.style.top = Math.max(8, Math.min(maxY, y)) + 'px';
  btn.style.right = 'auto';
  btn.style.bottom = 'auto';
}

function loadFloatPos() {
  try {
    const raw = localStorage.getItem(FLOAT_POS_KEY);
    if (!raw) return;
    const pos = JSON.parse(raw);
    if (typeof pos.x === 'number' && typeof pos.y === 'number') applyFloatPos(pos.x, pos.y);
  } catch (_) { /* ignore */ }
}

function bindFloatPtt() {
  const btn = $('#floatPtt');

  btn.addEventListener('pointerdown', (event) => {
    event.preventDefault();
    event.stopPropagation();
    try { btn.setPointerCapture(event.pointerId); } catch (_) { /* ignore */ }
    const rect = btn.getBoundingClientRect();
    floatDrag = {
      startX: event.clientX,
      startY: event.clientY,
      left: rect.left,
      top: rect.top,
      moved: false,
      // 按下 180ms 内没移动才判定为「说话」，否则算拖动
      timer: setTimeout(() => {
        if (floatDrag && !floatDrag.moved) pttDown(null);
      }, 180),
    };
  });

  btn.addEventListener('pointermove', (event) => {
    if (!floatDrag) return;
    const dx = event.clientX - floatDrag.startX;
    const dy = event.clientY - floatDrag.startY;
    if (!floatDrag.moved && (Math.abs(dx) > 10 || Math.abs(dy) > 10)) {
      floatDrag.moved = true;
      clearTimeout(floatDrag.timer);
    }
    if (floatDrag.moved) applyFloatPos(floatDrag.left + dx, floatDrag.top + dy);
  });

  const finish = () => {
    if (!floatDrag) return;
    clearTimeout(floatDrag.timer);
    const moved = floatDrag.moved;
    floatDrag = null;
    if (moved) {
      try {
        const rect = btn.getBoundingClientRect();
        localStorage.setItem(FLOAT_POS_KEY, JSON.stringify({ x: rect.left, y: rect.top }));
      } catch (_) { /* ignore */ }
    } else {
      pttUp();
    }
  };
  btn.addEventListener('pointerup', finish);
  btn.addEventListener('pointercancel', finish);
  btn.addEventListener('contextmenu', (e) => e.preventDefault());
}

function renderChannelHead() {
  if (!state.room) return;
  $('#chanName').textContent = state.room.name;
  $('#chanOnline').textContent = String(state.members.length);
  $('#memberCount').textContent = String(state.members.length);
}

function renderMembers() {
  const list = $('#memberList');
  list.innerHTML = '';
  const meId = state.you && state.you.id;
  for (const m of state.members) {
    const li = el('li', 'member-item');
    if (m.id === meId) li.classList.add('is-me');
    if (state.talker && state.talker.id === m.id) li.classList.add('is-talking');

    const av = el('div', 'member-avatar', initial(m.name));
    av.style.background = avatarColor(m.name);
    li.appendChild(av);
    li.appendChild(el('div', 'member-name', m.name + (m.id === meId ? '（我）' : '')));

    let tag = '';
    if (state.talker && state.talker.id === m.id) tag = '讲话中';
    else if (m.id === meId) tag = '在线';
    li.appendChild(el('div', 'member-tag', tag));
    list.appendChild(li);
  }
  $('#memberCount').textContent = String(state.members.length);
  $('#chanOnline').textContent = String(state.members.length);
}

function renderTalker() {
  const bar = $('#talkerBar');
  const text = $('#talkerText');
  const meId = state.you && state.you.id;

  if (state.ptt.granted) {
    bar.classList.add('active');
    text.textContent = '我正在讲话…';
  } else if (state.talker) {
    bar.classList.add('active');
    text.textContent = state.talker.name + (state.talker.id === meId ? '（我）' : '') + ' 正在讲话…';
  } else {
    bar.classList.remove('active');
    text.textContent = '频道空闲，按住按钮即可讲话';
  }
}

function appendChat(msg, mine) {
  const list = $('#chatList');
  const item = el('div', 'chat-item' + (mine ? ' mine' : ''));
  item.appendChild(el('div', 'chat-who', mine ? '我' : (msg.from ? msg.from.name : '未知')));
  item.appendChild(el('div', 'chat-text', msg.text));
  list.appendChild(item);
  trimChat(list);
  list.scrollTop = list.scrollHeight;
}

function appendSys(text) {
  if (!text) return;
  const list = $('#chatList');
  const item = el('div', 'chat-sys', text);
  list.appendChild(item);
  trimChat(list);
  list.scrollTop = list.scrollHeight;
}

/* 成员进出频道时在频道页顶部短暂显示提示 */
let sysBannerTimer = null;
function showSysBanner(msg) {
  const bar = $('#sysBanner');
  if (!bar || !msg || !msg.text) return;
  bar.textContent = msg.text;
  bar.classList.toggle('leave', msg.kind === 'leave');
  bar.classList.remove('hidden');
  if (sysBannerTimer) clearTimeout(sysBannerTimer);
  sysBannerTimer = setTimeout(() => {
    bar.classList.add('hidden');
    sysBannerTimer = null;
  }, 3200);
}

function hideSysBanner() {
  const bar = $('#sysBanner');
  if (bar) { bar.classList.add('hidden'); bar.textContent = ''; bar.classList.remove('leave'); }
  if (sysBannerTimer) { clearTimeout(sysBannerTimer); sysBannerTimer = null; }
}

function trimChat(list, max = 200) {
  while (list.children.length > max) list.removeChild(list.firstChild);
}

/* ------------------------------------------------------------------ PTT 交互 */

function setPttVisual(mode) {
  const btn = $('#pttBtn');
  const label = $('#pttLabel');
  const sub = $('#pttSub');
  btn.classList.remove('pending', 'talking', 'busy');
  const floatBtn = $('#floatPtt');
  if (floatBtn) {
    floatBtn.classList.toggle('pending', mode === 'pending');
    floatBtn.classList.toggle('talking', mode === 'talking');
  }
  if (mode === 'pending') {
    btn.classList.add('pending');
    label.textContent = '排队中';
    sub.textContent = '正在获取发言权';
  } else if (mode === 'talking') {
    btn.classList.add('talking');
    label.textContent = '正在说话';
    sub.textContent = '松开结束';
  } else if (mode === 'busy') {
    btn.classList.add('busy');
    label.textContent = '频道正忙';
    sub.textContent = '等对方说完再试';
  } else {
    label.textContent = '按住说话';
    sub.textContent = '松开结束';
  }
  renderTalker();
}

async function pttDown(event) {
  if (event) event.preventDefault();
  if (state.ptt.pressed) return;
  if (!state.connected || !state.room) { toast('尚未连接频道'); return; }

  state.ptt.pressed = true;
  try {
    await player.unlock();
    await capture.prepare();
  } catch (err) {
    state.ptt.pressed = false;
    setPttVisual('idle');
    toast(err && err.message ? err.message : '无法使用麦克风');
    return;
  }

  if (!state.ptt.pressed) return; // 授权过程中用户已松手
  setPttVisual('pending');
  vibrate(12);
  send({ t: 'ptt_start' });
}

function pttUp() {
  if (!state.ptt.pressed) return;
  state.ptt.pressed = false;
  if (state.ptt.granted) {
    state.ptt.granted = false;
    capture.stop();
    send({ t: 'ptt_stop' });
  }
  setPttVisual('idle');
}

/* ------------------------------------------------------------------ 屏幕常亮 */

async function requestWakeLock() {
  if (!state.prefs.wakeLock || !state.room) return;
  if (!('wakeLock' in navigator)) return;
  if (state.wakeLock) return;
  try {
    state.wakeLock = await navigator.wakeLock.request('screen');
    state.wakeLock.addEventListener('release', () => { state.wakeLock = null; });
  } catch (_) { /* 用户拒绝或无权限 */ }
}

async function releaseWakeLock() {
  try { if (state.wakeLock) await state.wakeLock.release(); } catch (_) { /* ignore */ }
  state.wakeLock = null;
}

/* ------------------------------------------------------------------ 离开频道 */

async function leaveChannel(silent) {
  const wasInRoom = !!state.room;
  // 1) 先停采集，避免退出过程中还有音频帧发出
  if (state.ptt.granted) { state.ptt.granted = false; capture.stop(); }
  state.ptt.pressed = false;
  // 2) 通知服务端退出，之后服务端不再向本连接转发任何音频
  send({ t: 'leave' });
  await capture.dispose();
  await releaseWakeLock();
  // 3) 清空本地播放队列，退出后不再出声
  player.flush();

  state.room = null;
  state.you = null;
  state.members = [];
  state.talker = null;
  state.pin = '';
  $('#memberList').innerHTML = '';
  $('#chatList').innerHTML = '';
  hideSysBanner();
  setPttVisual('idle');
  switchScreen('lobby');
  if (wasInRoom && !silent) toast('已退出频道');
}

/** 断开连接：退出频道后主动关掉 WebSocket，且不自动重连（大厅的「重新连接」可恢复） */
async function disconnectAll() {
  await leaveChannel(true);

  state.manualClose = true;
  const ws = state.ws;
  if (ws) {
    ws.__manual = true;
    try { ws.close(); } catch (_) { /* ignore */ }
  }
  state.ws = null;
  state.connected = false;
  if (state.reconnectTimer) { clearTimeout(state.reconnectTimer); state.reconnectTimer = null; }
  state.reconnectAttempt = 0;
  updateConnUI();
  toast('已断开连接');
}

/* ------------------------------------------------------------------ 事件绑定 */

const player = new AudioPlayer({ sampleRate: 16000, latency: 0.12 });
const capture = new AudioCapture({
  sampleRate: 16000,
  frameSize: 1280,
  onFrame: (int16) => {
    if (!state.ptt.granted || !state.connected) return;
    if (!state.ws || state.ws.readyState !== 1) return;
    const buf = new ArrayBuffer(4 + int16.byteLength);
    const bytes = new Uint8Array(buf);
    bytes[0] = 0x01;
    bytes[1] = 0x00;
    const seq = state.seq++ & 0xffff;
    bytes[2] = seq & 0xff;
    bytes[3] = (seq >> 8) & 0xff;
    bytes.set(new Uint8Array(int16.buffer, int16.byteOffset, int16.byteLength), 4);
    try { state.ws.send(buf); } catch (_) { /* ignore */ }
  },
});

function bindEvents() {
  $('#refreshRooms').addEventListener('click', fetchRooms);
  $('#lobbyReconnect').addEventListener('click', reconnectLobby);

  // 口令显示/隐藏切换
  const bindEye = (btnSel, inputSel) => {
    const btn = $(btnSel);
    const input = $(inputSel);
    if (!btn || !input) return;
    btn.addEventListener('click', () => {
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      btn.textContent = show ? '🙈' : '👁';
    });
  };
  bindEye('#pinToggle', '#pinInput');
  bindEye('#managePinToggle', '#managePinInput');

  // 频道管理（改口令 / 删除）
  $('#manageClose').addEventListener('click', () => $('#roomManageDialog').classList.add('hidden'));
  $('#manageSave').addEventListener('click', manageSavePin);
  $('#manageDelete').addEventListener('click', manageDelete);

  $('#pinCancel').addEventListener('click', () => {
    state.pendingJoin = null;
    $('#pinDialog').classList.add('hidden');
  });
  $('#pinOk').addEventListener('click', () => {
    const pin = $('#pinInput').value.trim();
    if (!pin) { toast('请输入口令'); return; }
    const pending = state.pendingJoin;
    const remember = $('#rememberPin');
    const remembered = !remember || remember.checked;
    $('#pinDialog').classList.add('hidden');
    if (pending) {
      savePin(pending.roomId, remembered ? pin : '');
      doJoin(pending.roomId, pin);
    }
  });
  $('#pinInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#pinOk').click(); });

  $('#leaveBtn').addEventListener('click', leaveChannel);
  $('#disconnectBtn').addEventListener('click', disconnectAll);
  $('#reconnectBtn').addEventListener('click', reconnectNow);

  $$('.tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      const name = tab.dataset.tab;
      state.tab = name;
      $$('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === name));
      $('#tab-members').classList.toggle('hidden', name !== 'members');
      $('#tab-chat').classList.toggle('hidden', name !== 'chat');
    });
  });

  $('#chatForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const input = $('#chatInput');
    const text = input.value.trim();
    if (!text) return;
    send({ t: 'msg', text });
    input.value = '';
  });

  const btn = $('#pttBtn');
  btn.addEventListener('pointerdown', (e) => {
    btn.setPointerCapture && e.pointerId != null && btn.setPointerCapture(e.pointerId);
    pttDown(e);
  });
  btn.addEventListener('pointerup', (e) => { e.preventDefault(); pttUp(); });
  btn.addEventListener('pointercancel', () => pttUp());
  btn.addEventListener('pointerleave', () => { if (state.ptt.granted) pttUp(); });
  btn.addEventListener('contextmenu', (e) => e.preventDefault());
  // 兜底：某些老浏览器只派发 touch/mouse 事件
  btn.addEventListener('touchstart', (e) => { if (!window.PointerEvent) { e.preventDefault(); pttDown(e); } }, { passive: false });
  btn.addEventListener('touchend', (e) => { if (!window.PointerEvent) { e.preventDefault(); pttUp(); } }, { passive: false });
  btn.addEventListener('mousedown', (e) => { if (!window.PointerEvent) pttDown(e); });
  btn.addEventListener('mouseup', () => { if (!window.PointerEvent) pttUp(); });

  // 桌面端空格键按住说话
  window.addEventListener('keydown', (e) => {
    if (e.code === 'Space' && state.room && document.activeElement.tagName !== 'INPUT') {
      e.preventDefault();
      if (!e.repeat) pttDown(null);
    }
  });
  window.addEventListener('keyup', (e) => {
    if (e.code === 'Space' && state.room) { e.preventDefault(); pttUp(); }
  });

  // 页面切走时立即停止发送，避免麦克风持续占用
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      if (state.ptt.pressed) pttUp();
    } else if (state.room) {
      requestWakeLock();
    }
  });
  window.addEventListener('blur', () => { if (state.ptt.pressed) pttUp(); });
  window.addEventListener('pagehide', () => { if (state.ptt.pressed) pttUp(); });

  // 设置
  $('#settingsBtn').addEventListener('click', () => {
    $('#serverUrlInput').value = getServerBase();
    $('#settingsDialog').classList.remove('hidden');
  });
  $('#serverSaveBtn').addEventListener('click', applyServerBase);
  $('#selfCheckBtn').addEventListener('click', runSelfCheck);
  $('#settingsClose').addEventListener('click', () => $('#settingsDialog').classList.add('hidden'));
  $('#volumeRange').addEventListener('input', (e) => {
    const v = Number(e.target.value) / 100;
    state.prefs.volume = v;
    player.setVolume(v);
    savePrefs();
  });
  $('#vibrateToggle').addEventListener('change', (e) => {
    state.prefs.vibrate = e.target.checked; savePrefs();
  });
  $('#wakeLockToggle').addEventListener('change', async (e) => {
    state.prefs.wakeLock = e.target.checked;
    savePrefs();
    if (e.target.checked) requestWakeLock(); else releaseWakeLock();
  });
  bindFloatPtt();
  loadFloatPos();

  $('#nameInput').addEventListener('change', (e) => {
    state.prefs.name = e.target.value.trim().slice(0, 16);
    savePrefs();
  });
}

/* ------------------------------------------------------------------ 启动 */

function checkSecureContext() {
  const secure = location.protocol === 'https:'
    || ['localhost', '127.0.0.1', '::1'].includes(location.hostname);
  if (!secure) {
    $('#insecureBanner').classList.remove('hidden');
  }
  return secure;
}

function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  if (location.protocol !== 'https:' && location.hostname !== 'localhost') return;
  navigator.serviceWorker.register('sw.js').catch(() => { /* 忽略注册失败 */ });
}

function init() {
  loadPrefs();
  bindEvents();
  checkSecureContext();
  updateConnUI();
  fetchConfig();
  fetchRooms();
  registerServiceWorker();
  window.addEventListener('beforeunload', () => { state.manualClose = true; });

  // App（file://）环境下必须先配置服务器地址
  if (!getServerBase()) {
    $('#serverUrlInput').value = '';
    $('#settingsDialog').classList.remove('hidden');
    toast('请先填写服务器地址，例如 http://192.168.1.10:28088');
    return;
  }

  // 预热连接：提前建立 WebSocket，减少第一次按下说话的等待
  ensureConnected().catch(() => { /* 由用户操作触发重试 */ });
}

init();
})();
