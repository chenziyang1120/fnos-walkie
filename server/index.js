'use strict';
/**
 * 飞牛OS 对讲机 —— 服务端入口
 *
 *   node server/index.js
 * 环境变量：PORT / HOST / DATA_DIR / TLS_CERT / TLS_KEY / SAMPLE_RATE / FRAME_SIZE
 */

const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const os = require('node:os');

const { WebSocketServer } = require('ws');

const config = require('./config');
const { RoomStore } = require('./rooms');
const { Hub } = require('./hub');
const { createRequestHandler } = require('./http-app');
const { log, allowFileOrigin } = require('./util');

function createServers() {
  const store = new RoomStore(config.dataDir);
  const hub = new Hub(store, {
    sampleRate: config.sampleRate,
    frameSize: config.frameSize,
    version: config.version,
  });
  const handler = createRequestHandler({ store, hub, config });

  let server;
  if (config.useTls) {
    let key, cert;
    try {
      key = fs.readFileSync(config.tlsKey);
      cert = fs.readFileSync(config.tlsCert);
    } catch (err) {
      console.error('[boot] 读取证书失败，请检查 TLS_KEY / TLS_CERT：' + err.message);
      process.exit(1);
    }
    server = https.createServer({ key, cert, minVersion: 'TLSv1.2' }, handler);
  } else {
    server = http.createServer(handler);
  }

  const wss = new WebSocketServer({
    server,
    path: '/ws',
    maxPayload: 64 * 1024,
    perMessageDeflate: false, // 音频小帧压缩无收益，反而增加延迟
    // 同源校验：阻止恶意网页用访客浏览器连内网 WS 偷听（跨站 WebSocket 劫持）
    verifyClient: (info, done) => {
      const origin = info.origin || (info.req.headers && info.req.headers.origin);
      if (!origin) return done(true);            // 非浏览器客户端
      // 5+App：本地页面以 file:// 加载，Origin 为 file:// 或 null，不是跨站请求
      if (allowFileOrigin(origin)) return done(true);
      const host = info.req.headers && info.req.headers.host;
      try {
        const u = new URL(origin);
        if (u.host === host) return done(true);
        const allowed = String(process.env.ALLOWED_ORIGINS || '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        if (allowed.includes(origin)) return done(true);
      } catch (_) { /* 非法 Origin 按拒绝处理 */ }
      log('[ws] 拒绝跨站连接 origin=' + origin + ' host=' + host);
      done(false, 403, 'Forbidden');
    },
  });
  hub.attach(wss);

  server.on('clientError', (err, socket) => {
    if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
  });

  return { server, wss, store, hub };
}

function lanAddresses() {
  const out = [];
  const ifaces = os.networkInterfaces();
  for (const name of Object.keys(ifaces)) {
    for (const info of ifaces[name] || []) {
      if (info.family === 'IPv4' && !info.internal) out.push(info.address);
    }
  }
  return out;
}

function main() {
  const { server, wss, store, hub } = createServers();
  const scheme = config.useTls ? 'https' : 'http';

  server.listen(config.port, config.host, () => {
    const addr = server.address();
    const port = addr && addr.port ? addr.port : config.port;
    log('==============================================');
    log(' 飞牛OS 对讲机服务端 v' + config.version + ' 已启动');
    log(' 监听：' + config.host + ':' + port + (config.useTls ? '（HTTPS）' : '（HTTP）'));
    log(' 本机：' + scheme + '://127.0.0.1:' + port);
    for (const ip of lanAddresses()) log(' 局域网：' + scheme + '://' + ip + ':' + port);
    log(' 数据目录：' + config.dataDir + '    频道数：' + store.rooms.size);
    if (!config.useTls) {
      log(' 提示：当前为 HTTP，手机浏览器会禁用麦克风。正式使用请配置证书后以 HTTPS 启动。');
    }
    log('==============================================');
    log('READY ' + JSON.stringify({ port }));
  });

  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.error('[boot] 端口 ' + config.port + ' 已被占用，请更换 PORT');
    } else {
      console.error('[boot] 服务启动失败：' + err.message);
    }
    process.exit(1);
  });

  let closing = false;
  const shutdown = (signal) => {
    if (closing) return;
    closing = true;
    log('收到 ' + signal + '，正在关闭…');
    hub.close();
    try { wss.close(); } catch (_) { /* ignore */ }
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

if (require.main === module) main();

module.exports = { createServers };
