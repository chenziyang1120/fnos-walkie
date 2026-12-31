'use strict';
/**
 * 运行配置：全部可通过环境变量覆盖，方便 Docker 部署。
 */

const path = require('node:path');
const fs = require('node:fs');

const ROOT = path.resolve(__dirname, '..');

function envInt(name, def) {
  const raw = process.env[name];
  if (!raw) return def;
  const n = parseInt(raw, 10);
  return Number.isFinite(n) ? n : def;
}

const config = {
  root: ROOT,
  publicDir: path.join(ROOT, 'public'),
  dataDir: process.env.DATA_DIR || path.join(ROOT, 'data'),
  port: envInt('PORT', 28088),
  host: process.env.HOST || '0.0.0.0',
  // 语音参数：16kHz 单声道 16bit，80ms 一帧
  sampleRate: envInt('SAMPLE_RATE', 16000),
  frameSize: envInt('FRAME_SIZE', 1280),
  // 可选 TLS：不配置则以 HTTP 启动（此时手机端浏览器无法授权麦克风，仅适合本机调试）
  tlsCert: pickFile(process.env.TLS_CERT, path.join(ROOT, 'certs', 'server.crt')),
  tlsKey: pickFile(process.env.TLS_KEY, path.join(ROOT, 'certs', 'server.key')),
  version: readVersion(),
};

/** 只在文件真实存在时启用 TLS；路径配错时回退 HTTP，避免容器起不来 */
function pickFile(envValue, defaultPath) {
  const candidate = envValue || defaultPath;
  if (!candidate) return '';
  try {
    if (fs.existsSync(candidate) && fs.statSync(candidate).size > 0) return candidate;
  } catch (_) { /* ignore */ }
  if (envValue) console.warn('[config] 证书文件不存在，已忽略：' + envValue);
  return '';
}

function readVersion() {
  try {
    return JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version || '1.0.0';
  } catch (_) {
    return '1.0.0';
  }
}

config.useTls = !!(config.tlsCert && config.tlsKey);

module.exports = config;
