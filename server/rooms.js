'use strict';
/**
 * 频道（房间）仓库：持久化 + 运行时成员状态。
 *
 * 安全相关：
 *  - 口令以 scrypt 加盐哈希存储（不是裸 SHA256），数据文件泄露也无法直接读出明文；
 *  - 兼容旧版 SHA256 记录，老用户首次用正确口令登录时自动升级为 scrypt；
 *  - 每个房间有独立的「管理密钥」，只有创建者能改口令/删除房间，服务端只存其哈希。
 */

const fs = require('node:fs');
const path = require('node:path');
const { shortId, log, cleanText } = require('./util');
const { hashSecret, verifySecret, randomToken, sha256, safeEqual } = require('./crypto');
const { evaluatePin } = require('./policy');

const BUILTIN_ROOM_ID = 'main';
const MAX_ROOMS = 64;

function emptyRuntime() {
  return {
    members: new Map(),
    talker: null,
    talkerSince: 0,
    lastAudioAt: 0,
  };
}

class RoomStore {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.file = path.join(dataDir, 'rooms.json');
    /** @type {Map<string, object>} */
    this.rooms = new Map();
    this.load();
  }

  load() {
    try {
      const raw = fs.readFileSync(this.file, 'utf8');
      const list = JSON.parse(raw);
      if (Array.isArray(list)) {
        for (const r of list) {
          if (!r || !r.id) continue;
          this.rooms.set(r.id, {
            id: r.id,
            name: cleanText(r.name, 24) || r.id,
            // 新格式：pin = {algo:'scrypt', salt, hash, N, r, p}
            pin: r.pin && r.pin.hash ? r.pin : null,
            // 旧格式：pinHash = sha256(...)，保留用于一次性升级
            legacyPinHash: !r.pin && r.pinHash ? String(r.pinHash) : null,
            ownerHash: r.ownerHash || null,
            builtin: !!r.builtin,
            createdAt: r.createdAt || Date.now(),
            updatedAt: r.updatedAt || r.createdAt || Date.now(),
            ...emptyRuntime(),
          });
        }
      }
    } catch (err) {
      if (err.code !== 'ENOENT') log('[rooms] 读取频道配置失败：' + err.message);
    }

    if (!this.rooms.has(BUILTIN_ROOM_ID)) {
      this.rooms.set(BUILTIN_ROOM_ID, {
        id: BUILTIN_ROOM_ID,
        name: '公共频道',
        pin: null,
        legacyPinHash: null,
        ownerHash: null,
        builtin: true,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        ...emptyRuntime(),
      });
    }
    this.save();
  }

  save() {
    const list = [...this.rooms.values()].map((r) => ({
      id: r.id,
      name: r.name,
      pin: r.pin,
      legacyPinHash: r.legacyPinHash,
      ownerHash: r.ownerHash,
      builtin: !!r.builtin,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    }));
    try {
      fs.mkdirSync(this.dataDir, { recursive: true });
      // 口令哈希属于敏感数据，收紧文件权限
      fs.writeFileSync(this.file, JSON.stringify(list, null, 2), { encoding: 'utf8', mode: 0o600 });
      try { fs.chmodSync(this.file, 0o600); } catch (_) { /* Windows 上可能不支持 */ }
    } catch (err) {
      log('[rooms] 保存频道配置失败：' + err.message);
    }
  }

  /** 对外展示：绝不包含口令哈希、管理密钥等任何敏感字段 */
  list() {
    return [...this.rooms.values()]
      .map((r) => ({
        id: r.id,
        name: r.name,
        locked: this.hasPin(r),
        builtin: !!r.builtin,
        online: r.members.size,
      }))
      .sort((a, b) => {
        if (a.builtin !== b.builtin) return a.builtin ? -1 : 1;
        return a.createdAt - b.createdAt;
      });
  }

  hasPin(room) {
    return !!(room && (room.pin || room.legacyPinHash));
  }

  get(id) {
    return this.rooms.get(id);
  }

  /**
   * 按显示名找频道（去空白、忽略大小写）。
   * 网页端从 /api/rooms 拿到 id 再 join 不会踩坑；原生端手输频道名容易把名字当 id 发过来，
   * 这里兜底一次，避免明明存在却提示「房间不存在」。
   */
  findByName(name) {
    const target = String(name == null ? '' : name).trim().toLowerCase();
    if (!target) return null;
    for (const room of this.rooms.values()) {
      if (String(room.name || '').trim().toLowerCase() === target) return room;
    }
    return null;
  }

  /**
   * 创建频道。
   * @param {string} name 频道名
   * @param {string} pin  明文口令，可空（受 REQUIRE_PIN 策略约束）
   * @returns {Promise<{ok:boolean, error?:string, room?:object, ownerKey?:string}>}
   */
  async create(name, pin) {
    if (this.rooms.size >= MAX_ROOMS) {
      return { ok: false, error: '频道数量已达上限（' + MAX_ROOMS + '）' };
    }
    const cleanName = cleanText(name, 24);
    if (!cleanName) return { ok: false, error: '频道名称不能为空' };

    const pinText = String(pin == null ? '' : pin).trim();
    const requirePin = process.env.REQUIRE_PIN === '1' || process.env.REQUIRE_PIN === 'true';
    if (!pinText && requirePin) return { ok: false, error: '当前已开启「强制口令」，必须设置频道口令' };

    if (pinText) {
      const verdict = evaluatePin(pinText);
      if (!verdict.ok) return { ok: false, error: verdict.reason };
    }

    for (const r of this.rooms.values()) {
      if (r.name === cleanName) return { ok: false, error: '同名频道已存在' };
    }

    const id = shortId(6);
    const ownerKey = randomToken(32);           // 只在创建时返回一次，服务端只存哈希
    const room = {
      id,
      name: cleanName,
      pin: pinText ? await hashSecret(pinText) : null,
      legacyPinHash: null,
      ownerHash: sha256(ownerKey),
      builtin: false,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      ...emptyRuntime(),
    };
    this.rooms.set(id, room);
    this.save();
    return { ok: true, room, ownerKey };
  }

  /**
   * 校验口令。旧版 SHA256 记录校验通过后自动升级为 scrypt。
   * @returns {Promise<boolean>}
   */
  async verifyPin(room, pin) {
    if (!room) return false;
    if (!this.hasPin(room)) return true;        // 公开频道

    const pinText = String(pin == null ? '' : pin);

    if (room.pin) {
      const ok = await verifySecret(pinText, room.pin);
      return ok;
    }

    // —— 兼容旧数据：sha256('fnos-walkie::' + pin)
    if (room.legacyPinHash) {
      const legacy = sha256('fnos-walkie::' + pinText);
      if (!safeEqual(legacy, room.legacyPinHash)) return false;
      try {
        room.pin = await hashSecret(pinText);
        room.legacyPinHash = null;
        room.updatedAt = Date.now();
        this.save();
        log('[rooms] 频道 ' + room.name + ' 的口令存储已从 SHA256 升级为 scrypt');
      } catch (err) {
        log('[rooms] 升级口令存储失败：' + err.message);
      }
      return true;
    }

    return false;
  }

  async setPin(room, pin) {
    const verdict = evaluatePin(pin);
    if (!verdict.ok) return { ok: false, error: verdict.reason };
    room.pin = await hashSecret(String(pin).trim());
    room.legacyPinHash = null;
    room.updatedAt = Date.now();
    this.save();
    return { ok: true };
  }

  /** 校验管理密钥（高熵随机串，比较哈希即可） */
  verifyOwner(room, ownerKey) {
    if (!room || !room.ownerHash || !ownerKey) return false;
    return safeEqual(sha256(String(ownerKey)), room.ownerHash);
  }

  remove(room) {
    if (!room || room.builtin) return false;
    this.rooms.delete(room.id);
    this.save();
    return true;
  }
}

module.exports = { RoomStore, BUILTIN_ROOM_ID };
