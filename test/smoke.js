'use strict';
/**
 * 端到端冒烟测试：真实拉起服务端，用两个 WebSocket 客户端跑完整对讲流程。
 *   node test/smoke.js
 */

const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const WebSocket = require('ws');

const SERVER_ENTRY = path.join(__dirname, '..', 'server', 'index.js');
const ADMIN_PIN = 'Test-Admin-2026';
const results = [];

function record(pass, name, detail) {
  results.push({ pass, name, detail });
  console.log((pass ? '  \u2713 ' : '  \u2717 ') + name + (detail ? '  -> ' + detail : ''));
}

async function check(name, fn) {
  try {
    await fn();
    record(true, name);
  } catch (err) {
    record(false, name, err.message);
  }
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg || '断言失败');
}

// ------------------------------------------------------------------ 服务端

function startServer(options = {}) {
  return new Promise((resolve, reject) => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fnos-walkie-test-'));
    // 可预置数据文件（用于验证旧版口令记录迁移）
    if (options.seed) {
      fs.writeFileSync(path.join(dataDir, 'rooms.json'), JSON.stringify(options.seed), 'utf8');
    }
    const proc = spawn(process.execPath, [SERVER_ENTRY], {
      env: { ...process.env, PORT: '0', HOST: '127.0.0.1', DATA_DIR: dataDir, ADMIN_PIN },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      try { proc.kill(); } catch (_) { /* ignore */ }
      reject(new Error('服务端启动超时\n' + out));
    }, 15000);

    proc.stdout.on('data', (buf) => {
      out += buf.toString('utf8');
      const m = out.match(/READY (\{[^}]*\})/);
      if (m && !done) {
        done = true;
        clearTimeout(timer);
        resolve({ proc, port: JSON.parse(m[1]).port, dataDir, log: () => out });
      }
    });
    proc.stderr.on('data', (buf) => { out += buf.toString('utf8'); });
    proc.on('exit', (code) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      reject(new Error('服务端异常退出 code=' + code + '\n' + out));
    });
  });
}

// ------------------------------------------------------------------ 客户端

class Client {
  constructor(url) {
    this.ws = new WebSocket(url);
    this.queue = [];
    this.waiters = [];
    this.ws.on('message', (data, isBinary) => {
      if (isBinary) {
        this.push({ t: '__binary', payload: Buffer.from(data) });
      } else {
        try { this.push(JSON.parse(data.toString('utf8'))); } catch (_) { /* ignore */ }
      }
    });
  }

  push(msg) {
    const i = this.waiters.findIndex((w) => w.pred(msg));
    if (i >= 0) {
      const [w] = this.waiters.splice(i, 1);
      clearTimeout(w.timer);
      w.resolve(msg);
    } else {
      this.queue.push(msg);
    }
  }

  waitFor(pred, timeout = 3000, label = '') {
    const i = this.queue.findIndex(pred);
    if (i >= 0) return Promise.resolve(this.queue.splice(i, 1)[0]);
    return new Promise((resolve, reject) => {
      const w = { pred, resolve };
      w.timer = setTimeout(() => {
        const k = this.waiters.indexOf(w);
        if (k >= 0) this.waiters.splice(k, 1);
        reject(new Error('等待超时：' + (label || '消息')));
      }, timeout);
      this.waiters.push(w);
    });
  }

  open() {
    return new Promise((resolve, reject) => {
      this.ws.once('open', resolve);
      this.ws.once('error', reject);
    });
  }

  /** 清空历史消息，用于把断言锚定在「此后新到达的事件」上 */
  reset() { this.queue = []; }

  send(obj) {
    try { this.ws.send(JSON.stringify(obj)); } catch (_) { /* 连接可能已被服务端断开 */ }
  }
  sendBinary(buf) { this.ws.send(buf, { binary: true }); }
  close() { try { this.ws.close(); } catch (_) { /* ignore */ } }
}

function pcmFrame(seq, samples) {
  const buf = Buffer.alloc(4 + samples * 2);
  buf[0] = 0x01;
  buf[1] = 0x00;
  buf.writeUInt16LE(seq & 0xffff, 2);
  for (let i = 0; i < samples; i++) {
    buf.writeInt16LE(Math.round(Math.sin((i / samples) * Math.PI * 2) * 12000), 4 + i * 2);
  }
  return buf;
}

// ------------------------------------------------------------------ 主流程

async function main() {
  console.log('\n[1/4] 启动服务端…');
  // 预置一条旧格式（裸 SHA256）口令记录，验证兼容与自动升级
  const legacyPin = 'oldpass-2026';
  const legacySeed = [{
    id: 'legacy1',
    name: '旧频道',
    builtin: false,
    createdAt: Date.now(),
    pinHash: crypto.createHash('sha256').update('fnos-walkie::' + legacyPin).digest('hex'),
  }];
  const srv = await startServer({ seed: legacySeed });
  const httpBase = 'http://127.0.0.1:' + srv.port;
  const wsUrl = 'ws://127.0.0.1:' + srv.port + '/ws';
  console.log('      端口 ' + srv.port + '，数据目录 ' + srv.dataDir + '\n');

  console.log('[2/3] HTTP 接口与静态资源');
  await check('GET /api/health 返回 ok', async () => {
    const res = await fetch(httpBase + '/api/health');
    const body = await res.json();
    assert(res.ok && body.ok === true, 'health 异常：' + JSON.stringify(body));
  });

  await check('GET / 返回前端页面', async () => {
    const res = await fetch(httpBase + '/');
    const html = await res.text();
    assert(res.ok, '状态码 ' + res.status);
    assert(html.includes('对讲机'), '页面缺少标题关键字');
    assert(html.includes('app.js'), '页面未引用 app.js');
  });

  await check('GET /api/rooms 含内置频道', async () => {
    const res = await fetch(httpBase + '/api/rooms');
    const body = await res.json();
    assert(Array.isArray(body.rooms) && body.rooms.length >= 1, '频道列表为空');
    assert(body.rooms.some((r) => r.id === 'main'), '缺少 main 频道');
  });

  let lockedRoomId = '';
  let lockedOwnerKey = '';
  await check('POST /api/rooms 创建带口令频道', async () => {
    const res = await fetch(httpBase + '/api/rooms', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '测试频道', pin: 'Walkie-2026', adminPin: ADMIN_PIN }),
    });
    const body = await res.json();
    assert(body.ok === true, JSON.stringify(body));
    assert(body.room.locked === true, '未标记为需要口令');
    assert(typeof body.ownerKey === 'string' && body.ownerKey.length === 64, '未下发管理密钥');
    lockedRoomId = body.room.id;
    lockedOwnerKey = body.ownerKey;
  });

  await check('静态资源防目录穿越', async () => {
    const res = await fetch(httpBase + '/../server/index.js');
    assert(res.status === 404 || res.status === 403, '意外返回 ' + res.status);
  });

  console.log('\n[3/3] WebSocket 对讲流程');
  const A = new Client(wsUrl);
  const B = new Client(wsUrl);
  await Promise.all([A.open(), B.open()]);

  await check('连接后收到 hello（含采样率）', async () => {
    const a = await A.waitFor((m) => m.t === 'hello', 3000, 'A hello');
    const b = await B.waitFor((m) => m.t === 'hello', 3000, 'B hello');
    assert(a.sampleRate === 16000, '采样率异常 ' + a.sampleRate);
    assert(b.sampleRate === 16000, '采样率异常 ' + b.sampleRate);
  });

  await check('A 加入公共频道', async () => {
    A.send({ t: 'join', room: 'main', name: '甲' });
    const joined = await A.waitFor((m) => m.t === 'joined', 3000, 'A joined');
    assert(joined.room.id === 'main', '频道 ID 不符');
    assert(joined.you.name === '甲', '昵称不符');
    assert(joined.members.length === 1, '成员数应为 1，实际 ' + joined.members.length);
  });

  await check('B 加入后 A 收到成员更新', async () => {
    B.send({ t: 'join', room: 'main', name: '乙' });
    const joinedB = await B.waitFor((m) => m.t === 'joined', 3000, 'B joined');
    assert(joinedB.members.length === 2, 'B 看到的成员数应为 2');
    const peers = await A.waitFor((m) => m.t === 'peers' && m.members.length === 2, 3000, 'A peers');
    assert(peers.members.some((m) => m.name === '乙'), 'A 未看到乙');
  });

  await check('A 申请发言权成功，B 收到说话者通知', async () => {
    A.send({ t: 'ptt_start' });
    await A.waitFor((m) => m.t === 'ptt_granted', 3000, 'A ptt_granted');
    const talker = await B.waitFor((m) => m.t === 'talker', 3000, 'B talker');
    assert(talker.name === '甲', '说话者应为甲');
  });

  await check('发言权互斥：B 抢占被拒绝', async () => {
    B.send({ t: 'ptt_start' });
    const denied = await B.waitFor((m) => m.t === 'ptt_denied', 3000, 'B ptt_denied');
    assert(denied.reason === 'busy', '拒绝原因应为 busy');
    assert(denied.by === '甲', '应提示被甲占用，实际 ' + denied.by);
  });

  await check('语音帧广播到对端且内容一致', async () => {
    const frame = pcmFrame(7, 1280);
    A.sendBinary(frame);
    const got = await B.waitFor((m) => m.t === '__binary', 3000, 'B 音频帧');
    assert(got.payload.length === frame.length, '长度不一致 ' + got.payload.length + ' vs ' + frame.length);
    assert(got.payload.equals(frame), '音频内容不一致');
  });

  await check('未持有发言权的帧被服务端丢弃', async () => {
    const frame = pcmFrame(9, 1280);
    B.sendBinary(frame);
    await new Promise((r) => setTimeout(r, 300));
    const leaked = B.queue.some((m) => m.t === '__binary');
    assert(!leaked, 'B 不应收到自己的帧');
    // A 也不应该收到 B 的帧
    assert(!A.queue.some((m) => m.t === '__binary'), 'A 不应收到无发言权的帧');
  });

  await check('A 松手后 B 收到结束通知', async () => {
    A.send({ t: 'ptt_stop' });
    const end = await B.waitFor((m) => m.t === 'talker_end', 3000, 'B talker_end');
    assert(!!end.id, '缺少说话者 ID');
  });

  await check('发言权释放后 B 可正常发言', async () => {
    B.send({ t: 'ptt_start' });
    await B.waitFor((m) => m.t === 'ptt_granted', 3000, 'B ptt_granted');
    B.send({ t: 'ptt_stop' });
    await A.waitFor((m) => m.t === 'talker_end', 3000, 'A talker_end');
  });

  await check('文字消息双向可达', async () => {
    A.send({ t: 'msg', text: '收到请回答' });
    const mine = await A.waitFor((m) => m.t === 'msg', 3000, 'A 回显');
    assert(mine.text === '收到请回答', '回显内容不符');
    const other = await B.waitFor((m) => m.t === 'msg', 3000, 'B 收到消息');
    assert(other.from.name === '甲', '发送者应为甲');
  });

  await check('口令错误被拒绝', async () => {
    const C = new Client(wsUrl);
    await C.open();
    await C.waitFor((m) => m.t === 'hello', 3000, 'C hello');
    C.send({ t: 'join', room: lockedRoomId, name: '丙', pin: '0000' });
    const err = await C.waitFor((m) => m.t === 'error', 3000, 'C error');
    assert(/口令/.test(err.msg), '应提示口令错误，实际：' + err.msg);
    C.close();
  });

  await check('口令正确可进入加密频道', async () => {
    const C = new Client(wsUrl);
    await C.open();
    await C.waitFor((m) => m.t === 'hello', 3000, 'C hello');
    C.send({ t: 'join', room: lockedRoomId, name: '丙', pin: 'Walkie-2026' });
    const joined = await C.waitFor((m) => m.t === 'joined', 3000, 'C joined');
    assert(joined.room.id === lockedRoomId, '频道不符');
    C.close();
  });

  await check('成员断开后名单更新', async () => {
    A.reset();
    B.close();
    const peers = await A.waitFor((m) => m.t === 'peers' && m.members.length === 1, 4000, 'A peers 更新');
    assert(peers.members.length === 1, '断开后应剩 1 人');
  });

  await check('说话中掉线自动释放发言权', async () => {
    A.reset();
    const D = new Client(wsUrl);
    await D.open();
    await D.waitFor((m) => m.t === 'hello', 3000, 'D hello');
    D.send({ t: 'join', room: 'main', name: '丁' });
    await D.waitFor((m) => m.t === 'joined', 3000, 'D joined');
    await A.waitFor((m) => m.t === 'peers' && m.members.length === 2, 3000, 'A peers 2');
    D.send({ t: 'ptt_start' });
    await D.waitFor((m) => m.t === 'ptt_granted', 3000, 'D granted');
    await A.waitFor((m) => m.t === 'talker', 3000, 'A talker');
    D.close();
    const end = await A.waitFor((m) => m.t === 'talker_end', 4000, 'A talker_end');
    assert(!!end.id, '缺少释放通知');
    A.reset();
    A.send({ t: 'ptt_start' });
    try {
      await A.waitFor((m) => m.t === 'ptt_granted', 3000, 'A 重新获得发言权');
    } catch (err) {
      throw new Error(err.message + '，A 实际收到：' + JSON.stringify(A.queue.map((m) => m.t)));
    }
    A.send({ t: 'ptt_stop' });
  });

  console.log('\n[4/4] 安全加固');

  await check('弱口令被服务端拒绝（123456）', async () => {
    const res = await fetch(httpBase + '/api/rooms', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '弱口令频道', pin: '123456', adminPin: ADMIN_PIN }),
    });
    const body = await res.json();
    assert(res.status === 400 && body.ok === false, '应拒绝，实际 ' + res.status + ' ' + JSON.stringify(body));
  });

  await check('过短口令被拒绝（1234）', async () => {
    const res = await fetch(httpBase + '/api/rooms', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '短口令频道', pin: '1234', adminPin: ADMIN_PIN }),
    });
    const body = await res.json();
    assert(res.status === 400, '应拒绝，实际 ' + res.status);
    assert(/至少/.test(body.error || ''), '错误信息应说明长度要求：' + body.error);
  });

  await check('跨站写请求被拒绝（Origin 校验）', async () => {
    const res = await fetch(httpBase + '/api/rooms', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'http://evil.example.com' },
      body: JSON.stringify({ name: '跨站频道', pin: 'Walkie-2026' }),
    });
    assert(res.status === 403, '应返回 403，实际 ' + res.status);
  });

  await check('跨站 WebSocket 连接被拒绝', async () => {
    const evil = new WebSocket(wsUrl, { origin: 'http://evil.example.com' });
    const blocked = await new Promise((resolve) => {
      const timer = setTimeout(() => resolve(false), 4000);
      evil.on('open', () => { clearTimeout(timer); resolve(false); });
      evil.on('error', () => { clearTimeout(timer); resolve(true); });
    });
    try { evil.close(); } catch (_) { /* ignore */ }
    assert(blocked, '跨站 WS 应被拒绝，实际建立成功');
  });

  await check('管理密钥错误无法改口令', async () => {
    const res = await fetch(httpBase + '/api/rooms/' + lockedRoomId + '/pin', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ownerKey: 'f'.repeat(64), pin: 'NewPass-2026' }),
    });
    assert(res.status === 403, '应返回 403，实际 ' + res.status);
  });

  await check('管理密钥正确可改口令', async () => {
    const res = await fetch(httpBase + '/api/rooms/' + lockedRoomId + '/pin', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ownerKey: lockedOwnerKey, pin: 'NewPass-2026' }),
    });
    const body = await res.json();
    assert(body.ok === true, JSON.stringify(body));
  });

  await check('改密后旧口令失效、新口令可用', async () => {
    const c1 = new Client(wsUrl);
    await c1.open();
    await c1.waitFor((m) => m.t === 'hello', 3000, 'c1 hello');
    c1.send({ t: 'join', room: lockedRoomId, name: '戊', pin: 'Walkie-2026' });
    const err = await c1.waitFor((m) => m.t === 'error', 5000, 'c1 error');
    assert(/口令/.test(err.msg || ''), '旧口令应被拒，实际：' + err.msg);
    c1.close();

    const c2 = new Client(wsUrl);
    await c2.open();
    await c2.waitFor((m) => m.t === 'hello', 3000, 'c2 hello');
    c2.send({ t: 'join', room: lockedRoomId, name: '戊', pin: 'NewPass-2026' });
    await c2.waitFor((m) => m.t === 'joined', 5000, 'c2 joined');
    c2.close();
  });

  await check('旧版 SHA256 口令可登录并自动升级为 scrypt', async () => {
    const c = new Client(wsUrl);
    await c.open();
    await c.waitFor((m) => m.t === 'hello', 3000, 'legacy hello');
    c.send({ t: 'join', room: 'legacy1', name: '老用户', pin: legacyPin });
    await c.waitFor((m) => m.t === 'joined', 5000, 'legacy joined');
    c.close();

    const raw = JSON.parse(fs.readFileSync(path.join(srv.dataDir, 'rooms.json'), 'utf8'));
    const room = raw.find((r) => r.id === 'legacy1');
    assert(room, '找不到 legacy1 记录');
    assert(room.pin && room.pin.algo === 'scrypt', '未升级为 scrypt：' + JSON.stringify(room.pin && room.pin.algo));
    assert(!room.legacyPinHash, '旧哈希未清除');
  });

  await check('口令不以明文落盘', async () => {
    const raw = fs.readFileSync(path.join(srv.dataDir, 'rooms.json'), 'utf8');
    assert(!raw.includes('NewPass-2026'), '发现明文口令 NewPass-2026');
    assert(!raw.includes(legacyPin), '发现明文旧口令');
  });

  await check('连续错误口令触发断开与封禁（独立实例）', async () => {
    const srv2 = await startServer();
    try {
      const http2 = 'http://127.0.0.1:' + srv2.port;
      const ws2 = 'ws://127.0.0.1:' + srv2.port + '/ws';
      const created = await (await fetch(http2 + '/api/rooms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: '封禁测试', pin: 'Walkie-2026', adminPin: ADMIN_PIN }),
      })).json();
      assert(created.ok, JSON.stringify(created));

      const attacker = new Client(ws2);
      await attacker.open();
      await attacker.waitFor((m) => m.t === 'hello', 3000, 'attacker hello');

      let closed = false;
      attacker.ws.on('close', () => { closed = true; });
      let sawTooMany = false;
      let attempts = 0;

      // 串行尝试：每次等上一个请求真正返回，模拟真实爆破节奏
      for (let i = 0; i < 8 && !closed; i++) {
        attacker.reset();
        attacker.send({ t: 'join', room: created.room.id, name: '攻击者', pin: 'guess' + i });
        attempts++;
        try {
          const msg = await attacker.waitFor((m) => m.t === 'error', 9000, 'error' + i);
          if (/次数过多/.test(msg.msg || '')) { sawTooMany = true; break; }
        } catch (_) {
          break;   // 连接已被服务端断开
        }
      }
      await new Promise((r) => setTimeout(r, 500));
      assert(attempts >= 5, '应至少尝试 5 次，实际 ' + attempts);
      assert(closed || sawTooMany, '连续错误口令应触发断开或封禁提示（attempts=' + attempts + ' closed=' + closed + '）');
    } finally {
      try { srv2.proc.kill(); } catch (_) { /* ignore */ }
    }
  });

  await check('单 IP 连接数超限被拒绝（公网防护）', async () => {
    const srv4 = await startServer();
    try {
      const url4 = 'ws://127.0.0.1:' + srv4.port + '/ws';
      const held = [];
      for (let i = 0; i < 10; i++) {
        const c = new Client(url4);
        await c.open();
        held.push(c);
      }
      await new Promise((r) => setTimeout(r, 300));

      const extra = new Client(url4);
      let closedCode = null;
      extra.ws.on('close', (code) => { closedCode = code; });
      try {
        await extra.open();
      } catch (_) {
        closedCode = -1;
      }
      await new Promise((r) => setTimeout(r, 900));
      assert(closedCode === 1013, '第 11 个连接应被 1013 拒绝，实际 ' + closedCode);

      for (const c of held) c.close();
      extra.close();
    } finally {
      try { srv4.proc.kill(); } catch (_) { /* ignore */ }
    }
  });

  A.close();
  try { srv.proc.kill(); } catch (_) { /* ignore */ }
  await new Promise((r) => setTimeout(r, 200));

  const failed = results.filter((r) => !r.pass);
  console.log('\n---------------------------------------------');
  console.log('通过 ' + (results.length - failed.length) + ' / ' + results.length);
  if (failed.length) {
    console.log('失败项：');
    for (const f of failed) console.log('  - ' + f.name + '：' + f.detail);
    process.exit(1);
  }
  console.log('全部通过 ✅');
  process.exit(0);
}

main().catch((err) => {
  console.error('测试执行失败：', err);
  process.exit(1);
});
