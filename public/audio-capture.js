/**
 * 麦克风采集封装：AudioWorklet 取 PCM，按 80ms 一帧回调。
 *
 * 为什么不用 ES module / 外部 worklet 文件：
 * HBuilderX 打包的 App 用 file:// 加载本地页面，浏览器会以 CORS 拒绝加载
 * type=module 脚本以及 AudioWorklet 的脚本文件。所以这里改成
 * 「普通脚本 + window 挂载」和「Worklet 内联成 Blob」，http(s) 与 file 协议都能跑。
 *
 * 说明：AudioWorkletNode 必须处于有下游连接的渲染图里才会持续被调用，
 * 因此把它接到一个 gain=0 的节点再连到 destination（不会产生回授）。
 */

(function () {
  "use strict";

  // 内联的 Worklet 源码（与原 pcm-worklet.js 完全一致）
  const WORKLET_SOURCE = "/**\n * \u91c7\u96c6\u7aef AudioWorklet\uff1a\u628a\u9ea6\u514b\u98ce\u6d6e\u70b9\u91c7\u6837\u964d\u91c7\u6837\u6210 16kHz / \u5355\u58f0\u9053 / int16 PCM\uff0c\n * \u6309\u56fa\u5b9a\u5e27\u957f\uff08\u9ed8\u8ba4 1280 \u91c7\u6837 = 80ms\uff09\u7528 postMessage \u9001\u56de\u4e3b\u7ebf\u7a0b\u3002\n *\n * \u91c7\u7528\u7ebf\u6027\u63d2\u503c\u7684\u5206\u6570\u91cd\u91c7\u6837\uff0c\u4e0d\u4f9d\u8d56\u6d4f\u89c8\u5668\u662f\u5426\u652f\u6301\u6307\u5b9a AudioContext \u91c7\u6837\u7387\u3002\n */\n\nclass PCMCaptureProcessor extends AudioWorkletProcessor {\n  constructor(options) {\n    super();\n    const opts = (options && options.processorOptions) || {};\n    this.targetRate = opts.targetRate || 16000;\n    this.frameSize = opts.frameSize || 1280;\n    this.ratio = sampleRate / this.targetRate; // \u6bcf\u4e2a\u8f93\u51fa\u91c7\u6837\u5bf9\u5e94\u591a\u5c11\u8f93\u5165\u91c7\u6837\n    this.phase = 0;   // \u76f8\u5bf9\u5f53\u524d\u8f93\u5165\u7f13\u51b2\u533a\u7684\u5206\u6570\u4f4d\u7f6e\n    this.prev = 0;    // \u4e0a\u4e00\u7f13\u51b2\u533a\u7684\u6700\u540e\u4e00\u4e2a\u91c7\u6837\uff0c\u4f9b\u8de8\u7f13\u51b2\u533a\u63d2\u503c\n    this.out = new Int16Array(this.frameSize);\n    this.outLen = 0;\n    this.running = false;\n\n    this.port.onmessage = (event) => {\n      const cmd = event.data && event.data.cmd;\n      if (cmd === 'start') {\n        this.running = true;\n        this.phase = 0;\n        this.prev = 0;\n        this.outLen = 0;\n      } else if (cmd === 'stop') {\n        this.running = false;\n        if (this.outLen > 0) this.flush();\n      }\n    };\n  }\n\n  push(sample) {\n    let s = sample;\n    if (s > 1) s = 1; else if (s < -1) s = -1;\n    this.out[this.outLen++] = s < 0 ? s * 0x8000 : s * 0x7fff;\n    if (this.outLen >= this.frameSize) this.flush();\n  }\n\n  flush() {\n    const frame = this.out.slice(0, this.outLen);\n    this.port.postMessage(frame, [frame.buffer]);\n    this.outLen = 0;\n  }\n\n  process(inputs) {\n    if (!this.running) return true;\n    const input = inputs[0];\n    const src = input && input[0];\n    if (!src || src.length === 0) return true;\n\n    while (this.phase < src.length) {\n      const i0 = Math.floor(this.phase);\n      const frac = this.phase - i0;\n      const s0 = i0 === 0 ? this.prev : src[i0 - 1];\n      const s1 = src[i0];\n      this.push(s0 + (s1 - s0) * frac);\n      this.phase += this.ratio;\n    }\n    this.phase -= src.length;\n    this.prev = src[src.length - 1];\n    return true;\n  }\n}\n\nregisterProcessor('pcm-capture', PCMCaptureProcessor);\n";

class AudioCapture {
  constructor({ sampleRate = 16000, frameSize = 1280, onFrame } = {}) {
    this.targetRate = sampleRate;
    this.frameSize = frameSize;
    this.onFrame = onFrame;
    this.ctx = null;
    this.stream = null;
    this.node = null;
    this.sink = null;
    this.ready = false;
    this.active = false;
  }

  get supported() {
    return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.AudioWorkletNode);
  }

  /** 首次调用会申请麦克风权限；重复调用只是确保上下文处于运行态。 */
  async prepare() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') await this.ctx.resume();
      return;
    }
    if (!this.supported) {
      throw new Error('当前浏览器不支持音频采集（需要 HTTPS + 新版浏览器）');
    }

    const Ctx = window.AudioContext || window.webkitAudioContext;
    // 尽量让上下文直接工作在 16k；即便浏览器忽略该参数，worklet 内部也会重采样
    this.ctx = new Ctx({ sampleRate: this.targetRate, latencyHint: 'interactive' });
    if (this.ctx.state === 'suspended') await this.ctx.resume();

    await this.loadWorklet();

    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
      video: false,
    });

    this.source = this.ctx.createMediaStreamSource(this.stream);
    this.node = new AudioWorkletNode(this.ctx, 'pcm-capture', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [1],
      processorOptions: { targetRate: this.targetRate, frameSize: this.frameSize },
    });
    this.node.port.onmessage = (event) => {
      if (!this.active) return;
      const data = event.data;
      if (data && data.length && this.onFrame) this.onFrame(data);
    };

    this.sink = this.ctx.createGain();
    this.sink.gain.value = 0;
    this.source.connect(this.node);
    this.node.connect(this.sink);
    this.sink.connect(this.ctx.destination);

    this.ready = true;
  }

  /** 加载 Worklet：内联成 Blob，file:// 下同样可用 */
  async loadWorklet() {
    const blob = new Blob([WORKLET_SOURCE], { type: "application/javascript" });
    const url = URL.createObjectURL(blob);
    try {
      await this.ctx.audioWorklet.addModule(url);
    } catch (err) {
      throw new Error("音频处理模块加载失败：" + (err && err.message ? err.message : err));
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  start() {
    if (!this.node) return;
    this.active = true;
    this.node.port.postMessage({ cmd: 'start' });
  }

  stop() {
    this.active = false;
    if (this.node) this.node.port.postMessage({ cmd: 'stop' });
  }

  /** 彻底释放麦克风（离开频道时调用，避免持续占用录音权限） */
  async dispose() {
    this.stop();
    this.ready = false;
    try { if (this.stream) this.stream.getTracks().forEach((t) => t.stop()); } catch (_) { /* ignore */ }
    try { if (this.source) this.source.disconnect(); } catch (_) { /* ignore */ }
    try { if (this.node) this.node.disconnect(); } catch (_) { /* ignore */ }
    try { if (this.sink) this.sink.disconnect(); } catch (_) { /* ignore */ }
    try { if (this.ctx) await this.ctx.close(); } catch (_) { /* ignore */ }
    this.stream = null;
    this.node = null;
    this.sink = null;
    this.source = null;
    this.ctx = null;
    this.active = false;
  }
}

  window.AudioCapture = AudioCapture;
})();

