'use strict';
/**
 * Hub：WebSocket 连接管理 + 频道协议处理。
 *
 * 协议
 *  - 文本帧（JSON 控制消息）
 *  - 二进制帧（语音）：[0]=0x01 PCM  [1]=保留  [2..3]=序号(u16LE)  [4..]=int16LE / 单声道 / 16kHz
 *
 * 客户端 -> 服务端
 *  {t:'join', room, name, pin}   加入频道
 *  {t:'leave'}                   离开频道
 *  {t:'ptt_start'}               申请发言权
 *  {t:'ptt_stop'}                释放发言权
 *  {t:'msg', text}               发送文字消息
 *  {t:'ping'}                    应用层心跳
 *
 * 服务端 -> 客户端
 *  {t:'hello', ...}             连接建立后的服务端信息
 *  {t:'joined', room, you, members, talker, sampleRate}
 *  {t:'peers', members}
 *  {t:'talker', id, name}
 *  {t:'talker_end', id}
 *  {t:'ptt_granted'}
 *  {t:'ptt_denied', reason, by}
 *  {t:'msg', from, text, ts, kind}
 *  {t:'error', msg}
 *  {t:'pong'}
 */

const { shortId, log, cleanText } = require('./util');
const { Throttle, sleep } = require('./throttle');
const { burnTime, withHashSlot } = require('./crypto');

const MAX_MEMBERS_PER_ROOM = 32;
const MAX_AUTH_FAILURES_PER_CONN = 5;              // 单连接口令错误上限，超过直接断开
const AUTH_FAIL_MESSAGE = '频道不存在或口令错误';   // 统一措辞，避免被用来探测频道是否存在
const MAX_FRAME_BYTES = 16 * 1024;          // 单个语音帧上限
const MAX_TEXT_LEN = 500;
const TALKER_MAX_HOLD_MS = 120 * 1000;      // 单次发言硬上限，防止客户端异常卡住发言权
const AUDIO_FPS_LIMIT = 100;                // 每秒语音帧上限（80ms/帧 时理论值 12.5）
const MSG_FPS_LIMIT = 30;                   // 每秒控制消息上限
const JOIN_TIMEOUT_MS = 15 * 1000;

class Hub {
  constructor(store, options = {}) {
    this.store = store;
    this.sampleRate = options.sampleRate || 16000;
    this.frameSize = options.frameSize || 1280;
    this.version = options.version || '1.0.0';
    /** @type {Map<string, object>} connId -> conn */
    this.conns = new Map();
    /** 口令失败节流（按来源 IP） */
    this.throttle = new Throttle();
    /** 每 IP 连接计数，公网场景防止单点占满连接 */
    this.ipCounts = new Map();
    this.maxConnections = options.maxConnections || 200;
    this.maxConnPerIp = options.maxConnPerIp || 10;
    this.heartbeatTimer = setInterval(() => this.heartbeat(), 25000);
    if (this.heartbeatTimer.unref) this.heartbeatTimer.unref();
  }

  close() {
    clearInterval(this.heartbeatTimer);
    for (const conn of this.conns.values()) {
      try { conn.ws.close(1001, 'server shutdown'); } catch (_) { /* ignore */ }
    }
    this.conns.clear();
  }

  /** 挂载到 ws.Server 实例 */
  attach(wss) {
    wss.on('connection', (ws, req) => this.handleConnection(ws, req));
  }

  handleConnection(ws, req) {
    const trustProxy = process.env.TRUST_PROXY === '1' || process.env.TRUST_PROXY === 'true';
    const forwarded = trustProxy && req && req.headers && req.headers['x-forwarded-for']
      ? String(req.headers['x-forwarded-for']).split(',')[0].trim()
      : '';
    const conn = {
      id: shortId(8),
      ws,
      ip: (req && (req.socket.remoteAddress || '')) || '',
      clientIp: forwarded || (req && (req.socket.remoteAddress || '')) || 'unknown',
      room: null,
      member: null,
      alive: true,
      joinedAt: Date.now(),
      audioWindowStart: Date.now(),
      audioCount: 0,
      msgWindowStart: Date.now(),
      msgCount: 0,
      authFailures: 0,
      joining: false,
    };
    // ---- 公网连接数保护：单 IP 与全局都要限制 ----
    const ipKey = conn.clientIp;
    const perIp = this.ipCounts.get(ipKey) || 0;
    if (this.conns.size >= this.maxConnections || perIp >= this.maxConnPerIp) {
      log('[ws] 连接被拒（' + (perIp >= this.maxConnPerIp ? '单 IP 超限' : '全局超限') + '）ip=' + ipKey);
      try { ws.close(1013, 'server busy'); } catch (_) { /* ignore */ }
      return;
    }
    conn.ipKey = ipKey;
    this.ipCounts.set(ipKey, perIp + 1);

    this.conns.set(conn.id, conn);
    log('[ws] 连接建立 ' + conn.id + ' (' + conn.ip + ')');

    // 未在限定时间内 join 的连接直接断开，避免裸连接占用
    conn.joinTimer = setTimeout(() => {
      if (!conn.member) { try { ws.close(4000, 'join timeout'); } catch (_) { /* ignore */ } }
    }, JOIN_TIMEOUT_MS);
    if (conn.joinTimer.unref) conn.joinTimer.unref();

    ws.on('message', (data, isBinary) => {
      try {
        if (isBinary || Buffer.isBuffer(data)) {
          if (isBinary) this.onAudio(conn, Buffer.isBuffer(data) ? data : Buffer.from(data));
          else this.onControl(conn, data.toString('utf8'));
        } else {
          this.onControl(conn, String(data));
        }
      } catch (err) {
        log('[ws] 处理消息异常 ' + conn.id + '：' + err.message);
      }
    });

    ws.on('pong', () => { conn.alive = true; });
    ws.on('close', () => this.handleClose(conn));
    ws.on('error', (err) => log('[ws] 连接错误 ' + conn.id + '：' + err.message));

    this.send(conn, {
      t: 'hello',
      server: 'fnos-walkie',
      version: this.version,
      sampleRate: this.sampleRate,
      frameSize: this.frameSize,
      maxMembers: MAX_MEMBERS_PER_ROOM,
    });
  }

  handleClose(conn) {
    clearTimeout(conn.joinTimer);
    this.leaveRoom(conn, true);
    this.conns.delete(conn.id);
    if (conn.ipKey) {
      const left = (this.ipCounts.get(conn.ipKey) || 1) - 1;
      if (left > 0) this.ipCounts.set(conn.ipKey, left);
      else this.ipCounts.delete(conn.ipKey);
    }
    log('[ws] 连接关闭 ' + conn.id);
  }

  heartbeat() {
    for (const conn of this.conns.values()) {
      if (!conn.alive) {
        log('[ws] 心跳超时，断开 ' + conn.id);
        try { conn.ws.terminate(); } catch (_) { /* ignore */ }
        continue;
      }
      conn.alive = false;
      try { conn.ws.ping(); } catch (_) { /* ignore */ }
    }
  }

  // ---------------------------------------------------------------- 收发基础

  send(conn, obj) {
    if (!conn || !conn.ws || conn.ws.readyState !== 1) return;
    try { conn.ws.send(JSON.stringify(obj)); } catch (_) { /* ignore */ }
  }

  sendError(conn, msg) {
    this.send(conn, { t: 'error', msg });
  }

  broadcast(room, obj, exceptConnId) {
    const payload = JSON.stringify(obj);
    for (const member of room.members.values()) {
      if (exceptConnId && member.connId === exceptConnId) continue;
      const c = this.conns.get(member.connId);
      if (c && c.ws.readyState === 1) {
        try { c.ws.send(payload); } catch (_) { /* ignore */ }
      }
    }
  }

  memberList(room) {
    return [...room.members.values()]
      .map((m) => ({ id: m.id, name: m.name, joinedAt: m.joinedAt }))
      .sort((a, b) => a.joinedAt - b.joinedAt);
  }

  // ---------------------------------------------------------------- 控制消息

  onControl(conn, raw) {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch (_) {
      return this.sendError(conn, '消息格式错误');
    }
    if (!msg || typeof msg.t !== 'string') return this.sendError(conn, '消息格式错误');

    // 控制消息限流
    const now = Date.now();
    if (now - conn.msgWindowStart >= 1000) { conn.msgWindowStart = now; conn.msgCount = 0; }
    conn.msgCount++;
    if (conn.msgCount > MSG_FPS_LIMIT) return;

    switch (msg.t) {
      case 'join':
        // 口令校验含慢哈希与退避等待，异步执行，不阻塞其它连接
        this.joinRoom(conn, msg).catch((err) => {
          log('[auth] join 处理异常：' + err.message);
          this.sendError(conn, '加入频道失败');
        });
        return;
      case 'leave': return this.leaveRoom(conn, true);
      case 'ptt_start': return this.startTalk(conn);
      case 'ptt_stop': return this.stopTalk(conn);
      case 'msg': return this.textMessage(conn, msg);
      case 'ping': return this.send(conn, { t: 'pong', ts: now });
      default: return this.sendError(conn, '未知消息类型：' + msg.t);
    }
  }

  /** 来源标识：默认取 socket 地址；反代后面部署时用 TRUST_PROXY=1 采信 X-Forwarded-For */
  clientKey(conn) {
    return conn.clientIp || 'unknown';
  }

  audit(result, conn, roomId, detail) {
    log('[auth ' + result + '] ip=' + this.clientKey(conn) + ' room=' + (roomId || '-') + ' ' + (detail || ''));
  }

  async joinRoom(conn, msg) {
    const roomId = cleanText(msg.room, 64);
    const name = cleanText(msg.name, 16);
    if (!name) return this.sendError(conn, '请先填写昵称');
    if (conn.joining) return this.sendError(conn, '上一次请求还在处理，请稍候');  // 同一连接串行处理
    conn.joining = true;

    try {
      const key = this.clientKey(conn);

      // 1) 封禁期内直接拒绝，不消耗哈希算力
      const state = this.throttle.get(key);
      if (state && state.blocked) {
        this.audit('fail', conn, roomId, '封禁中，剩余 ' + Math.ceil(state.waitMs / 1000) + 's');
        return this.sendError(conn, '尝试次数过多，请 ' + Math.max(1, Math.ceil(state.waitMs / 60000)) + ' 分钟后再试');
      }

      // 先按 ID 精确匹配；再按频道名兜底（原生端会把用户手输的频道名当 ID 发过来）
      const room = this.store.get(roomId) || this.store.findByName(roomId);

      // 2) 房间不存在：照样消耗一次慢哈希并计入失败，响应与口令错误完全一致，防止枚举
      if (!room) {
        await withHashSlot(burnTime);
        const r = this.throttle.fail(key);
        if (r.delayMs) await sleep(r.delayMs);
        this.audit('fail', conn, roomId, '房间不存在');
        return this.sendError(conn, AUTH_FAIL_MESSAGE);
      }

      // 3) 口令校验
      if (this.store.hasPin(room)) {
        const pin = String(msg.pin == null ? '' : msg.pin).trim();
        let ok = false;
        if (pin) {
          ok = await withHashSlot(() => this.store.verifyPin(room, pin));
        } else {
          await withHashSlot(burnTime);     // 未填口令也走一次慢哈希，隐藏「该频道是否需要口令」
        }

        if (!ok) {
          const r = this.throttle.fail(key);
          conn.authFailures += 1;
          this.audit('fail', conn, roomId, '口令错误（累计 ' + r.fails + ' 次）');
          if (r.delayMs) await sleep(r.delayMs);

          if (r.blocked || conn.authFailures >= MAX_AUTH_FAILURES_PER_CONN) {
            this.sendError(conn, '口令错误次数过多，连接已断开');
            try { conn.ws.close(4003, 'too many auth failures'); } catch (_) { /* ignore */ }
            return;
          }
          return this.sendError(conn, AUTH_FAIL_MESSAGE);
        }
      }

      if (room.members.size >= MAX_MEMBERS_PER_ROOM && !room.members.has(conn.id)) {
        return this.sendError(conn, '频道人数已满');
      }

      // 4) 通过校验
      this.throttle.success(key);
      conn.authFailures = 0;

      // 切换频道：先退出旧频道
      if (conn.room) this.leaveRoom(conn, true);

      const member = {
        id: shortId(6),
        name,
        connId: conn.id,
        joinedAt: Date.now(),
      };
      room.members.set(conn.id, member);
      conn.room = room;
      conn.member = member;
      clearTimeout(conn.joinTimer);

      this.audit('ok', conn, roomId, name + ' 进入频道，在线 ' + room.members.size);

      this.send(conn, {
        t: 'joined',
        room: { id: room.id, name: room.name, locked: this.store.hasPin(room) },
        you: { id: member.id, name: member.name },
        members: this.memberList(room),
        talker: room.talker,
        sampleRate: this.sampleRate,
        frameSize: this.frameSize,
      });
      this.broadcast(room, { t: 'peers', members: this.memberList(room) });
      this.broadcast(room, { t: 'sys', text: member.name + ' 加入了频道', kind: 'join', name: member.name }, conn.id);
    } finally {
      conn.joining = false;
    }
  }

  leaveRoom(conn, notify) {
    const room = conn.room;
    if (!room) return;
    const member = conn.member;
    room.members.delete(conn.id);
    if (member && room.talker === member.id) this.releaseTalker(room);

    conn.room = null;
    conn.member = null;

    if (member) {
      log('[room] ' + member.name + ' 离开频道 ' + room.name + '，在线 ' + room.members.size);
      if (notify) {
        this.broadcast(room, { t: 'peers', members: this.memberList(room) });
        this.broadcast(room, { t: 'sys', text: member.name + ' 已退出频道', kind: 'leave', name: member.name });
      }
    }
  }

  // ---------------------------------------------------------------- 发言权（PTT）

  startTalk(conn) {
    const room = conn.room;
    if (!room) return this.sendError(conn, '请先加入频道');
    const me = conn.member;

    if (room.talker && room.talker !== me.id) {
      const holder = room.members.get(this.connIdOfMember(room, room.talker));
      return this.send(conn, {
        t: 'ptt_denied',
        reason: 'busy',
        by: holder ? holder.name : '其他成员',
      });
    }

    room.talker = me.id;
    room.talkerSince = Date.now();
    room.lastAudioAt = 0;
    clearTimeout(room.talkerTimer);
    room.talkerTimer = setTimeout(() => {
      if (room.talker === me.id) {
        log('[ptt] ' + me.name + ' 发言超时，强制释放');
        this.releaseTalker(room);
      }
    }, TALKER_MAX_HOLD_MS);
    if (room.talkerTimer.unref) room.talkerTimer.unref();

    this.send(conn, { t: 'ptt_granted' });
    this.broadcast(room, { t: 'talker', id: me.id, name: me.name }, conn.id);
  }

  stopTalk(conn) {
    const room = conn.room;
    if (!room || !conn.member) return;
    if (room.talker !== conn.member.id) return;
    this.releaseTalker(room);
  }

  releaseTalker(room) {
    if (!room.talker) return;
    const id = room.talker;
    room.talker = null;
    room.talkerSince = 0;
    clearTimeout(room.talkerTimer);
    room.talkerTimer = null;
    this.broadcast(room, { t: 'talker_end', id });
  }

  connIdOfMember(room, memberId) {
    for (const [connId, m] of room.members) {
      if (m.id === memberId) return connId;
    }
    return null;
  }

  // ---------------------------------------------------------------- 语音帧

  onAudio(conn, buf) {
    const room = conn.room;
    if (!room || !conn.member) return;
    if (room.talker !== conn.member.id) return;            // 未持有发言权，丢弃
    if (buf.length < 4 || buf.length > MAX_FRAME_BYTES) return;
    if (buf[0] !== 0x01) return;                           // 未知帧类型

    const now = Date.now();
    if (now - conn.audioWindowStart >= 1000) { conn.audioWindowStart = now; conn.audioCount = 0; }
    conn.audioCount++;
    if (conn.audioCount > AUDIO_FPS_LIMIT) return;         // 超速直接丢弃

    room.lastAudioAt = now;
    for (const member of room.members.values()) {
      if (member.connId === conn.id) continue;
      const c = this.conns.get(member.connId);
      if (c && c.ws.readyState === 1) {
        try { c.ws.send(buf, { binary: true }); } catch (_) { /* ignore */ }
      }
    }
  }

  // ---------------------------------------------------------------- 文字消息

  textMessage(conn, msg) {
    const room = conn.room;
    if (!room || !conn.member) return this.sendError(conn, '请先加入频道');
    const text = cleanText(msg.text, MAX_TEXT_LEN);
    if (!text) return;

    const payload = {
      t: 'msg',
      from: { id: conn.member.id, name: conn.member.name },
      text,
      ts: Date.now(),
    };
    // 回显给自己（便于确认发送成功）
    this.send(conn, payload);
    this.broadcast(room, payload, conn.id);
  }

  // ---------------------------------------------------------------- 统计

  stats() {
    return {
      connections: this.conns.size,
      rooms: [...this.store.rooms.values()].map((r) => ({ id: r.id, name: r.name, online: r.members.size })),
    };
  }
}

module.exports = { Hub, MAX_MEMBERS_PER_ROOM };
