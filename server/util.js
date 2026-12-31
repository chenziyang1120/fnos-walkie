'use strict';
/**
 * 通用工具：短 ID、口令哈希、日志。
 */

const crypto = require('node:crypto');

// 去掉容易混淆的字符（0/o/1/l/i）
const ID_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';

function shortId(len = 6) {
  const bytes = crypto.randomBytes(len);
  let out = '';
  for (let i = 0; i < len; i++) out += ID_ALPHABET[bytes[i] % ID_ALPHABET.length];
  return out;
}

/** 频道口令不做明文存储，统一加盐哈希。 */
function hashPin(pin) {
  return crypto.createHash('sha256').update('fnos-walkie::' + String(pin)).digest('hex');
}

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function log(...args) {
  console.log('[' + stamp() + ']', ...args);
}

/** 清理昵称/频道名：去控制字符、压缩空白、限长。 */
function cleanText(input, maxLen) {
  const s = String(input == null ? '' : input)
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return s.slice(0, maxLen);
}

/**
 * 5+App（HBuilderX 打包）里的页面以 file:// 加载，WebSocket 握手的 Origin 为 file://，
 * 浏览器规范下同一情形也可能是字符串 null。二者都不是合法的 http(s) 源，需单独判定，
 * 否则会被同源校验当成跨站请求拒绝（现象：[ws] 拒绝跨站连接 origin=file://）。
 */
function isFileOrigin(origin) {
  return origin === 'file://' || origin === 'null';
}

/** 是否放行 file:// 来源。5+App 必需，默认放行；设 ALLOW_FILE_ORIGIN=0 可关闭 */
function allowFileOrigin(origin) {
  if (!isFileOrigin(origin)) return false;
  return String(process.env.ALLOW_FILE_ORIGIN || '1') !== '0';
}

module.exports = { shortId, hashPin, log, cleanText, isFileOrigin, allowFileOrigin };
