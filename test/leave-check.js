'use strict';
// 临时验收脚本：验证「退出频道」的三件事
//  1) 其他人收到 {t:'sys', kind:'leave', name, text:'X 已退出频道'}
//  2) 成员列表移除退出者
//  3) 退出者之后不再收到任何音频帧
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const WebSocket = require('ws');

const ENTRY = path.join(__dirname, '..', 'server', 'index.js');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function startServer() {
  return new Promise((resolve, reject) => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'walkie-leave-'));
    const proc = spawn(process.execPath, [ENTRY], {
      env: { ...process.env, PORT: '0', HOST: '127.0.0.1', DATA_DIR: dataDir },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    proc.stdout.on('data', (b) => {
      out += b.toString('utf8');
      const m = out.match(/READY (\{[^}]*\})/);
      if (m) resolve({ proc, info: JSON.parse(m[1]), dataDir });
    });
    proc.stderr.on('data', (b) => { out += b.toString('utf8'); });
    setTimeout(() => reject(new Error('启动超时: ' + out)), 15000);
  });
}

function client(port) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket('ws://127.0.0.1:' + port + '/ws');
    const inbox = [];
    ws.on('message', (data, isBinary) => inbox.push({ data, isBinary }));
    ws.on('open', () => resolve({ ws, inbox }));
    ws.on('error', reject);
  });
}

function send(ws, obj) { ws.send(JSON.stringify(obj)); }

async function collect(inbox, ms) {
  await wait(ms);
  const out = inbox.splice(0, inbox.length);
  return out.map(({ data, isBinary }) => isBinary ? { binary: true, len: data.length } : JSON.parse(data.toString('utf8')));
}

(async () => {
  const { proc, info } = await startServer();
  const port = info.port;
  let failed = 0;
  const ok = (cond, name, detail) => {
    console.log((cond ? '  \u2713 ' : '  \u2717 ') + name + (detail ? '  -> ' + detail : ''));
    if (!cond) failed++;
  };

  try {
    const A = await client(port);
    const B = await client(port);
    await wait(200);
    send(A.ws, { t: 'join', name: 'A', room: 'main' });
    send(B.ws, { t: 'join', name: 'B', room: 'main' });
    await wait(400);
    A.inbox.length = 0; B.inbox.length = 0;

    // A 说话，B 收帧
    send(A.ws, { t: 'ptt_start' });
    await wait(120);
    for (let i = 0; i < 5; i++) {
      const buf = Buffer.alloc(4 + 2560);
      buf[0] = 0x01; buf[1] = 0; buf.writeUInt16LE(i, 2);
      A.ws.send(buf, { binary: true });
      await wait(60);
    }
    await wait(150);
    const bFrames = B.inbox.filter((x) => x.isBinary).length;
    ok(bFrames >= 4, 'B 在频道内收到语音帧', bFrames + ' 帧');
    send(A.ws, { t: 'ptt_stop' });
    await wait(150);
    A.inbox.length = 0; B.inbox.length = 0;

    // B 退出频道
    send(B.ws, { t: 'leave' });
    await wait(300);
    const msgs = await collect(A.inbox, 50);
    const sys = msgs.find((m) => m && m.t === 'sys' && m.kind === 'leave');
    ok(!!sys, 'A 收到退出广播', sys ? JSON.stringify(sys) : '未收到');
    if (sys) {
      ok(sys.name === 'B', 'sys.name 为退出者昵称', String(sys.name));
      ok(sys.text === 'B 已退出频道', 'sys.text 文案正确', sys.text);
    }
    const peers = msgs.filter((m) => m && m.t === 'peers').pop();
    ok(!!peers && peers.members.length === 1, '成员列表只剩 1 人', peers ? peers.members.map((x) => x.name).join(',') : '无 peers');

    // B 退出后，A 继续发言，B 不应再收到任何音频
    B.inbox.length = 0;
    send(A.ws, { t: 'ptt_start' });
    await wait(120);
    for (let i = 0; i < 5; i++) {
      const buf = Buffer.alloc(4 + 2560);
      buf[0] = 0x01; buf[1] = 0; buf.writeUInt16LE(i, 2);
      A.ws.send(buf, { binary: true });
      await wait(60);
    }
    await wait(250);
    const leaked = B.inbox.filter((x) => x.isBinary).length;
    ok(leaked === 0, '退出后 B 不再收到音频', leaked + ' 帧');
    send(A.ws, { t: 'ptt_stop' });

    A.ws.close(); B.ws.close();
  } catch (err) {
    ok(false, '脚本异常', err.message);
  } finally {
    try { proc.kill(); } catch (_) {}
    console.log(failed === 0 ? '\n全部通过' : '\n失败 ' + failed + ' 项');
    process.exit(failed === 0 ? 0 : 1);
  }
})();
