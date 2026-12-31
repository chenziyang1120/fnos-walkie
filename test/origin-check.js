'use strict';
// 验收脚本：5+App 的 file:// 页面必须能连上，同时恶意跨站仍要被拒
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const WebSocket = require('ws');

const ENTRY = path.join(__dirname, '..', 'server', 'index.js');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function startServer(env = {}) {
  return new Promise((resolve, reject) => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'walkie-origin-'));
    const proc = spawn(process.execPath, [ENTRY], {
      env: { ...process.env, PORT: '0', HOST: '127.0.0.1', DATA_DIR: dataDir, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    proc.stdout.on('data', (b) => {
      out += b.toString('utf8');
      const m = out.match(/READY (\{[^}]*\})/);
      if (m) resolve({ proc, info: JSON.parse(m[1]) });
    });
    proc.stderr.on('data', (b) => { out += b.toString('utf8'); });
    setTimeout(() => reject(new Error('启动超时: ' + out)), 15000);
  });
}

function tryConnect(port, origin) {
  return new Promise((resolve) => {
    const opts = origin === undefined ? {} : { origin };
    const ws = new WebSocket('ws://127.0.0.1:' + port + '/ws', opts);
    let settled = false;
    ws.on('open', () => {
      if (settled) return;
      settled = true;
      ws.close();
      resolve({ ok: true });
    });
    ws.on('unexpected-response', (_req, res) => {
      if (settled) return;
      settled = true;
      resolve({ ok: false, status: res.statusCode });
    });
    ws.on('error', (err) => {
      if (settled) return;
      settled = true;
      resolve({ ok: false, error: err.message });
    });
    setTimeout(() => {
      if (!settled) { settled = true; try { ws.terminate(); } catch (_) {} resolve({ ok: false, error: 'timeout' }); }
    }, 5000);
  });
}

(async () => {
  const { proc, info } = await startServer();
  let failed = 0;
  const check = (cond, name, detail) => {
    console.log((cond ? '  \u2713 ' : '  \u2717 ') + name + (detail ? '  -> ' + detail : ''));
    if (!cond) failed++;
  };

  try {
    const r1 = await tryConnect(info.port, 'file://');
    check(r1.ok, 'Origin: file:// 可连接（5+App）', JSON.stringify(r1));

    const r2 = await tryConnect(info.port, 'null');
    check(r2.ok, 'Origin: null 可连接', JSON.stringify(r2));

    const r3 = await tryConnect(info.port);
    check(r3.ok, '无 Origin 可连接（原生客户端）', JSON.stringify(r3));

    const r4 = await tryConnect(info.port, 'https://evil.example.com');
    check(!r4.ok && r4.status === 403, '跨站 Origin 仍被拒', JSON.stringify(r4));

    const r5 = await tryConnect(info.port, 'http://127.0.0.1:' + info.port);
    check(r5.ok, '同源 http Origin 可连接（网页端）', JSON.stringify(r5));
  } catch (err) {
    check(false, '脚本异常', err.message);
  } finally {
    try { proc.kill(); } catch (_) {}
    console.log(failed === 0 ? '\n全部通过' : '\n失败 ' + failed + ' 项');
    process.exit(failed === 0 ? 0 : 1);
  }
})();
