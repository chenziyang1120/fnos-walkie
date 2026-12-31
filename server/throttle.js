'use strict';
/**
 * 失败节流：按来源 IP 统计口令错误次数，超过阈值后指数退避并临时封禁。
 * 目的不是「让用户等」，而是让在线爆破变得不划算。
 */

const WINDOW_MS = 10 * 60 * 1000;    // 统计窗口
const SOFT_LIMIT = 3;                // 达到该次数开始延迟响应
const HARD_LIMIT = 8;                // 达到该次数直接封禁
const BLOCK_MS = 15 * 60 * 1000;     // 封禁时长
const MAX_DELAY_MS = 8000;           // 单次最大延迟

class Throttle {
  constructor(opts = {}) {
    this.windowMs = opts.windowMs || WINDOW_MS;
    this.softLimit = opts.softLimit || SOFT_LIMIT;
    this.hardLimit = opts.hardLimit || HARD_LIMIT;
    this.blockMs = opts.blockMs || BLOCK_MS;
    this.maxDelayMs = opts.maxDelayMs || MAX_DELAY_MS;
    this.entries = new Map();
    this.timer = setInterval(() => this.sweep(), 5 * 60 * 1000);
    if (this.timer.unref) this.timer.unref();
  }

  get(key) {
    let e = this.entries.get(key);
    if (!e) return null;
    const now = Date.now();
    if (e.blockedUntil && e.blockedUntil > now) return { blocked: true, waitMs: e.blockedUntil - now, fails: e.fails };
    if (!e.blockedUntil && now - e.firstAt > this.windowMs) {
      this.entries.delete(key);
      return null;
    }
    return { blocked: false, waitMs: 0, fails: e.fails };
  }

  /** 记录一次失败，返回需要延迟的毫秒数 */
  fail(key) {
    const now = Date.now();
    let e = this.entries.get(key);
    if (!e || now - e.firstAt > this.windowMs) {
      e = { fails: 0, firstAt: now, blockedUntil: 0 };
      this.entries.set(key, e);
    }
    e.fails += 1;

    if (e.fails >= this.hardLimit) {
      e.blockedUntil = now + this.blockMs;
      return { blocked: true, waitMs: this.blockMs, fails: e.fails, delayMs: 0 };
    }
    if (e.fails >= this.softLimit) {
      const delayMs = Math.min(this.maxDelayMs, 500 * Math.pow(2, e.fails - this.softLimit));
      return { blocked: false, waitMs: 0, fails: e.fails, delayMs };
    }
    return { blocked: false, waitMs: 0, fails: e.fails, delayMs: 0 };
  }

  success(key) {
    this.entries.delete(key);
  }

  sweep() {
    const now = Date.now();
    for (const [key, e] of this.entries) {
      const expired = e.blockedUntil ? e.blockedUntil <= now : now - e.firstAt > this.windowMs;
      if (expired) this.entries.delete(key);
    }
  }

  size() {
    return this.entries.size;
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

module.exports = { Throttle, sleep };
