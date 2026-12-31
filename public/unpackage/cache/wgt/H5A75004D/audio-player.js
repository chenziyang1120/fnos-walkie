/* 播放端：接收服务端转发的 PCM 帧并排队播放（普通脚本版，file 协议下亦可用） */
(function () {
  "use strict";

/**
 * 播放端：接收服务端转发的 PCM 帧，用 AudioBufferSourceNode 排队播放。
 * 维护一个约 120ms 的抖动缓冲：缓冲耗尽或积压过多时重置时间线。
 */

const HEADER_BYTES = 4; // [0]=type [1]=保留 [2..3]=序号

class AudioPlayer {
  constructor({ sampleRate = 16000, latency = 0.12 } = {}) {
    this.sampleRate = sampleRate;
    this.latency = latency;
    this.ctx = null;
    this.gain = null;
    this.nextTime = 0;
    this.volume = 1;
    this.playing = 0;
  }

  /** 移动端必须在用户手势中解锁音频上下文 */
  async unlock() {
    if (!this.ctx) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      this.ctx = new Ctx({ latencyHint: 'interactive' });
      this.gain = this.ctx.createGain();
      this.gain.gain.value = this.volume;
      this.gain.connect(this.ctx.destination);
    }
    if (this.ctx.state === 'suspended') {
      try { await this.ctx.resume(); } catch (_) { /* ignore */ }
    }
  }

  setVolume(v) {
    this.volume = Math.max(0, Math.min(1, v));
    if (this.gain) this.gain.gain.value = this.volume;
  }

  /** @param {ArrayBuffer} buffer 服务端下发的二进制帧 */
  play(buffer) {
    if (!this.ctx || !this.gain) return;
    const byteLength = buffer.byteLength - HEADER_BYTES;
    if (byteLength <= 0) return;
    const count = Math.floor(byteLength / 2);

    const audioBuf = this.ctx.createBuffer(1, count, this.sampleRate);
    const channel = audioBuf.getChannelData(0);
    const view = new DataView(buffer);
    for (let i = 0; i < count; i++) {
      channel[i] = view.getInt16(HEADER_BYTES + i * 2, true) / 32768;
    }

    const src = this.ctx.createBufferSource();
    src.buffer = audioBuf;
    src.connect(this.gain);

    const now = this.ctx.currentTime;
    // 断流（nextTime 已过去）或积压超过 1.2s：重排时间线
    if (this.nextTime < now + 0.01 || this.nextTime > now + 1.2) {
      this.nextTime = now + this.latency;
    }
    try {
      src.start(this.nextTime);
    } catch (_) {
      return;
    }
    this.nextTime += audioBuf.duration;
  }

  /** 切换说话人时清空未播完的尾巴 */
  flush() {
    this.nextTime = 0;
  }

  async dispose() {
    try { if (this.gain) this.gain.disconnect(); } catch (_) { /* ignore */ }
    try { if (this.ctx) await this.ctx.close(); } catch (_) { /* ignore */ }
    this.ctx = null;
    this.gain = null;
    this.nextTime = 0;
  }
}


  window.AudioPlayer = AudioPlayer;
})();
