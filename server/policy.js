'use strict';
/**
 * 口令强度策略：长度、字符集、弱口令与模式检测。
 *
 * 面向对讲场景做了平衡——手机上输入不能太痛苦，但必须拦住
 * 「123456」「888888」这类几秒钟就能被试出来的口令。
 */

const MIN_LEN = 6;
const MAX_LEN = 32;
const ALLOWED = /^[A-Za-z0-9._-]+$/;

// 常见弱口令 / 项目相关词，统一小写比较
const BLACKLIST = new Set([
  '123456', '1234567', '12345678', '123456789', '1234567890',
  '111111', '000000', '666666', '888888', '999999', '121212',
  '654321', 'abc123', 'abcd1234', 'qwerty', 'qwerty123', 'password',
  'passwd', 'admin', 'admin123', 'root123', 'iloveyou', '520520',
  '1314520', 'woaini', 'woaini1314', 'a123456', 'aa123456', '123123',
  '112233', '123321', '88888888', '66666666', '00000000', '11111111',
  'walkie', 'fnos', 'fnos123', 'duihua', 'duijiangji',
]);

function isSequential(pin) {
  if (pin.length < 4) return false;
  let up = 1;
  let down = 1;
  for (let i = 1; i < pin.length; i++) {
    const diff = pin.charCodeAt(i) - pin.charCodeAt(i - 1);
    up = diff === 1 ? up + 1 : 1;
    down = diff === -1 ? down + 1 : 1;
    if (up >= 4 || down >= 4) return true;
  }
  return false;
}

function maxRepeat(pin) {
  let best = 1;
  let cur = 1;
  for (let i = 1; i < pin.length; i++) {
    cur = pin[i] === pin[i - 1] ? cur + 1 : 1;
    if (cur > best) best = cur;
  }
  return best;
}

/**
 * @returns {{ok: boolean, level: 'weak'|'medium'|'strong', reason?: string}}
 */
function evaluatePin(raw) {
  const pin = String(raw == null ? '' : raw).trim();

  if (!pin) return { ok: false, level: 'weak', reason: '请设置口令' };
  if (pin.length < MIN_LEN) {
    return { ok: false, level: 'weak', reason: '口令至少 ' + MIN_LEN + ' 位' };
  }
  if (pin.length > MAX_LEN) {
    return { ok: false, level: 'weak', reason: '口令最多 ' + MAX_LEN + ' 位' };
  }
  if (!ALLOWED.test(pin)) {
    return { ok: false, level: 'weak', reason: '只能使用字母、数字和 . _ -' };
  }
  if (BLACKLIST.has(pin.toLowerCase())) {
    return { ok: false, level: 'weak', reason: '这个口令太常见，容易被猜到' };
  }
  if (maxRepeat(pin) >= 4) {
    return { ok: false, level: 'weak', reason: '不要使用重复字符（如 111111）' };
  }
  if (isSequential(pin)) {
    return { ok: false, level: 'weak', reason: '不要使用连续序列（如 123456、abcdef）' };
  }

  // 强度评估：长度 + 字符种类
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

module.exports = { evaluatePin, MIN_LEN, MAX_LEN };
