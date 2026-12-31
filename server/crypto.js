'use strict';
/**
 * 口令学工具：加盐慢哈希（scrypt）+ 常量时间比较。
 *
 * 为什么不用裸 SHA256：SHA256 一次运算微秒级，6 位数字口令在离线环境下
 * 每秒可穷举千万次；scrypt 是内存硬 KDF，单次约 30~60ms 且吃 16MB 内存，
 * 让爆破成本上升 5 个数量级以上。
 */

const { randomBytes, scrypt, timingSafeEqual, createHash } = require('node:crypto');
const { promisify } = require('node:util');

const scryptAsync = promisify(scrypt);

// 参数跟随 OWASP 建议的内存上限区间；记录里会存下参数，未来调强不影响老数据校验
const KDF = Object.freeze({
  N: 16384,   // CPU/内存 成本
  r: 8,       // 块大小
  p: 1,       // 并行度
  keylen: 32,
  maxmem: 64 * 1024 * 1024,
});

/** 生成可落盘的口令记录（含算法、参数、随机盐、派生密钥） */
async function hashSecret(plain) {
  const salt = randomBytes(16);
  const derived = await scryptAsync(String(plain), salt, KDF.keylen, {
    N: KDF.N, r: KDF.r, p: KDF.p, maxmem: KDF.maxmem,
  });
  return {
    algo: 'scrypt',
    N: KDF.N,
    r: KDF.r,
    p: KDF.p,
    salt: salt.toString('base64'),
    hash: derived.toString('base64'),
  };
}

/** 校验口令；参数以记录为准，便于平滑升级强度 */
async function verifySecret(plain, record) {
  if (!record || !record.salt || !record.hash) return false;
  const salt = Buffer.from(record.salt, 'base64');
  const expected = Buffer.from(record.hash, 'base64');
  if (!salt.length || !expected.length) return false;

  const derived = await scryptAsync(String(plain), salt, expected.length, {
    N: record.N || KDF.N,
    r: record.r || KDF.r,
    p: record.p || KDF.p,
    maxmem: KDF.maxmem,
  });
  if (derived.length !== expected.length) return false;
  return timingSafeEqual(derived, expected);
}

/** 高熵随机串，用于房间管理密钥、会话票据 */
function randomToken(bytes = 32) {
  return randomBytes(bytes).toString('hex');
}

/** 高熵密钥只需快速哈希即可落盘（不可用于低熵口令） */
function sha256(text) {
  return createHash('sha256').update(String(text)).digest('hex');
}

/** 字符串常量时间比较，避免按字节提前返回泄露信息 */
function safeEqual(a, b) {
  const bufA = Buffer.from(String(a));
  const bufB = Buffer.from(String(b));
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

// 全局并发哈希闸门：即使被大量并发 join 刷接口，也只占用有限 CPU（防资源耗尽）
const MAX_CONCURRENT_HASH = 4;
let hashInflight = 0;
const hashWaiters = [];

async function withHashSlot(fn) {
  if (hashInflight >= MAX_CONCURRENT_HASH) {
    await new Promise((resolve) => hashWaiters.push(resolve));
  }
  hashInflight += 1;
  try {
    return await fn();
  } finally {
    hashInflight -= 1;
    const next = hashWaiters.shift();
    if (next) next();
  }
}

/** 用于「房间不存在」时也消耗同等算力，避免通过响应时间枚举房间 */
const DUMMY_RECORD = {
  algo: 'scrypt', N: KDF.N, r: KDF.r, p: KDF.p,
  salt: Buffer.alloc(16, 7).toString('base64'),
  hash: Buffer.alloc(32, 11).toString('base64'),
};

async function burnTime() {
  try {
    await verifySecret('dummy-pin-for-timing', DUMMY_RECORD);
  } catch (_) { /* ignore */ }
}

module.exports = { hashSecret, verifySecret, randomToken, sha256, safeEqual, burnTime, withHashSlot, KDF };
