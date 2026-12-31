'use strict';
/**
 * HTTP 层：静态资源 + REST 接口 + 安全响应头 + 同源校验。
 * 不依赖 express，只做本项目需要的最小实现。
 */

const fs = require('node:fs');
const path = require('node:path');
const { safeEqual } = require('./crypto');
const { log, allowFileOrigin } = require('./util');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

const CSP = [
  "default-src 'self'",
  // blob: 是给 AudioWorklet 内联模块用的：为了让 HBuilderX 打包的 App 在 file:// 下
  // 也能加载 worklet，前端把它改成了 Blob URL，浏览器端必须在 CSP 里放行，否则
  // 会报 "Unable to load a worklet's module"
  "script-src 'self' blob:",
  "worker-src 'self' blob:",
  "style-src 'self' 'unsafe-inline'",   // 图片头像等处用到内联 style 属性
  "img-src 'self' data:",
  "media-src 'self' blob:",
  "connect-src 'self' ws: wss:",
  "font-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': CSP,
  'Permissions-Policy': 'microphone=(self), camera=(), geolocation=(), payment=()',
};

const WRITE_METHODS = new Set(['POST', 'PUT', 'DELETE', 'PATCH']);

// 建房限流：每个 IP 每分钟最多 5 个，避免被刷满频道配额
const CREATE_LIMIT = 5;
const CREATE_WINDOW_MS = 60 * 1000;
const createHits = new Map();

function clientIp(req) {
  const trustProxy = process.env.TRUST_PROXY === '1' || process.env.TRUST_PROXY === 'true';
  if (trustProxy && req.headers['x-forwarded-for']) {
    const first = String(req.headers['x-forwarded-for']).split(',')[0].trim();
    if (first) return first;
  }
  return (req.socket && req.socket.remoteAddress) || 'unknown';
}

function allowCreate(ip) {
  const now = Date.now();
  const arr = (createHits.get(ip) || []).filter((t) => now - t < CREATE_WINDOW_MS);
  if (arr.length >= CREATE_LIMIT) {
    createHits.set(ip, arr);
    return false;
  }
  arr.push(now);
  createHits.set(ip, arr);
  return true;
}

/** 同源校验：带 Origin 的请求必须与 Host 一致（防跨站写操作） */
function isSameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;                       // curl / 原生客户端不带 Origin
  if (allowFileOrigin(origin)) return true;        // 5+App：file:// 页面（含 null）
  const host = req.headers.host;
  try {
    const u = new URL(origin);
    if (u.host === host) return true;
    const allowed = String(process.env.ALLOWED_ORIGINS || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    return allowed.includes(origin);
  } catch (_) {
    return false;
  }
}

/**
 * 调用方是否提供了正确的管理员口令。
 * 注意：未配置 ADMIN_PIN 时返回 false —— 不能把「没配管理员」当成「管理员校验通过」，
 * 否则任何请求都能靠它绕过管理密钥校验。是否需要管理员由 hasAdminPin() 判定。
 */
function isAdmin(body) {
  const adminPin = process.env.ADMIN_PIN;
  if (!adminPin) return false;
  const provided = String((body && (body.adminPin || body.admin)) || '');
  return !!provided && safeEqual(provided, adminPin);
}

function hasAdminPin() {
  return !!process.env.ADMIN_PIN;
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readBody(req, limit = 8192) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error('请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function readJson(req) {
  const raw = await readBody(req);
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch (_) {
    throw new Error('请求体不是合法 JSON');
  }
}

function serveStatic(req, res, publicDir, pathname, isHttps) {
  let rel = decodeURIComponent(pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  const target = path.join(publicDir, path.normalize(rel).replace(/^([/\\])+/, ''));
  if (!target.startsWith(publicDir)) {
    res.writeHead(403, SECURITY_HEADERS);
    return res.end('Forbidden');
  }

  let stat;
  try {
    stat = fs.statSync(target);
  } catch (_) {
    res.writeHead(404, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('404 Not Found');
  }
  if (stat.isDirectory()) {
    res.writeHead(403, SECURITY_HEADERS);
    return res.end('Forbidden');
  }

  const ext = path.extname(target).toLowerCase();
  const type = MIME[ext] || 'application/octet-stream';
  const isShell = ext === '.html' || ext === '.js' || ext === '.css' || ext === '.webmanifest';
  const headers = {
    ...SECURITY_HEADERS,
    'Content-Type': type,
    'Content-Length': stat.size,
    'Cache-Control': isShell ? 'no-cache' : 'public, max-age=86400',
  };
  if (isHttps) headers['Strict-Transport-Security'] = 'max-age=31536000; includeSubDomains';
  res.writeHead(200, headers);
  fs.createReadStream(target).pipe(res);
}

/**
 * @param {{store: import('./rooms').RoomStore, hub: import('./hub').Hub, config: object}} ctx
 */
function createRequestHandler(ctx) {
  const { store, hub, config } = ctx;

  return async function handle(req, res) {
    const url = new URL(req.url, 'http://' + (req.headers.host || 'localhost'));
    const pathname = url.pathname;
    const ip = clientIp(req);

    try {
      // ---- 写操作统一做同源校验
      if (WRITE_METHODS.has(req.method) && !isSameOrigin(req)) {
        log('[http] 拒绝跨站写请求 origin=' + req.headers.origin + ' ip=' + ip);
        return sendJson(res, 403, { ok: false, error: '来源不被允许' });
      }

      if (pathname === '/api/health') {
        return sendJson(res, 200, {
          ok: true,
          version: config.version,
          uptime: Math.round(process.uptime()),
          secure: !!config.useTls,
          ...hub.stats(),
        });
      }

      if (pathname === '/api/config') {
        return sendJson(res, 200, {
          version: config.version,
          sampleRate: config.sampleRate,
          frameSize: config.frameSize,
          secure: config.useTls,
          requirePin: process.env.REQUIRE_PIN === '1' || process.env.REQUIRE_PIN === 'true',
          adminRequired: hasAdminPin(),
        });
      }

      // ---- 管理员口令校验（管理页 admin.html 登录用；只验口令，不发任何数据）
      if (pathname === '/api/admin/check' && req.method === 'POST') {
        const body = await readJson(req);
        if (!hasAdminPin()) {
          return sendJson(res, 403, { ok: false, error: '服务端未配置管理员口令（ADMIN_PIN）' });
        }
        if (!isAdmin(body)) {
          log('[http] 管理口令校验失败 ip=' + ip);
          return sendJson(res, 401, { ok: false, error: '管理员口令不正确' });
        }
        return sendJson(res, 200, { ok: true });
      }

      if (pathname === '/api/rooms' && req.method === 'GET') {
        return sendJson(res, 200, { rooms: store.list() });
      }

      // ---- 创建频道
      if (pathname === '/api/rooms' && req.method === 'POST') {
        if (!allowCreate(ip)) {
          log('[http] 建房频率超限 ip=' + ip);
          return sendJson(res, 429, { ok: false, error: '创建太频繁，请稍后再试' });
        }
        const body = await readJson(req);
        // 建房只由管理员发起：前端已不提供建房入口，这里必须强制鉴权
        // 未配置 ADMIN_PIN 时接口直接关闭，避免“没配管理员=谁都能建”的漏洞
        if (!hasAdminPin()) {
          log('[http] 建房被拒：未配置 ADMIN_PIN ip=' + ip);
          return sendJson(res, 403, { ok: false, error: '服务端未配置管理员口令（ADMIN_PIN），无法创建频道' });
        }
        if (!isAdmin(body)) {
          log('[http] 建房缺少管理员口令 ip=' + ip);
          return sendJson(res, 403, { ok: false, error: '需要管理员口令才能创建频道' });
        }
        const result = await store.create(body.name, body.pin);
        if (!result.ok) return sendJson(res, 400, { ok: false, error: result.error });
        log('[http] 创建频道 ' + result.room.name + '(' + result.room.id + ') ip=' + ip);
        return sendJson(res, 200, {
          ok: true,
          room: {
            id: result.room.id,
            name: result.room.name,
            locked: !!result.room.pin,
          },
          // 管理密钥只在创建时返回一次，服务端只保存哈希
          ownerKey: result.ownerKey,
        });
      }

      // ---- 频道管理：改口令 / 删除
      const manageMatch = pathname.match(/^\/api\/rooms\/([a-z0-9]{1,32})(\/pin)?$/);
      if (manageMatch) {
        const roomId = manageMatch[1];
        const isPinPath = !!manageMatch[2];
        const room = store.get(roomId);

        if (req.method === 'PUT' && isPinPath) {
          if (!room) return sendJson(res, 404, { ok: false, error: '频道不存在' });
          const body = await readJson(req);
          if (!isAdmin(body) && !store.verifyOwner(room, body.ownerKey)) {
            log('[http] 改口令被拒 ip=' + ip + ' room=' + roomId);
            return sendJson(res, 403, { ok: false, error: '管理密钥不正确' });
          }
          const result = await store.setPin(room, body.pin);
          if (!result.ok) return sendJson(res, 400, { ok: false, error: result.error });
          log('[http] 频道 ' + room.name + ' 口令已更新 ip=' + ip);
          return sendJson(res, 200, { ok: true });
        }

        if (req.method === 'DELETE') {
          if (!room) return sendJson(res, 404, { ok: false, error: '频道不存在' });
          if (room.builtin) return sendJson(res, 400, { ok: false, error: '内置频道不可删除' });
          const body = await readJson(req);
          if (!isAdmin(body) && !store.verifyOwner(room, body.ownerKey)) {
            log('[http] 删除频道被拒 ip=' + ip + ' room=' + roomId);
            return sendJson(res, 403, { ok: false, error: '管理密钥不正确' });
          }
          if (room.members.size > 0) {
            return sendJson(res, 400, { ok: false, error: '频道内还有 ' + room.members.size + ' 人，请先让他们离开' });
          }
          store.remove(room);
          log('[http] 频道 ' + room.name + '(' + roomId + ') 已删除 ip=' + ip);
          return sendJson(res, 200, { ok: true });
        }

        return sendJson(res, 405, { ok: false, error: '不支持的请求方法' });
      }

      if (pathname.startsWith('/api/')) {
        return sendJson(res, 404, { ok: false, error: '接口不存在' });
      }

      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { ...SECURITY_HEADERS, Allow: 'GET, HEAD' });
        return res.end('Method Not Allowed');
      }

      return serveStatic(req, res, config.publicDir, pathname, !!config.useTls);
    } catch (err) {
      if (!res.headersSent) sendJson(res, 500, { ok: false, error: err.message === '请求体不是合法 JSON' ? err.message : '服务器内部错误' });
      else res.end();
      if (err.message !== '请求体不是合法 JSON') {
        console.error('[http] 处理请求失败：', err && err.message);
      }
    }
  };
}

module.exports = { createRequestHandler };
