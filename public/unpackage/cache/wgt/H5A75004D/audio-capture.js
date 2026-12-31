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

function sleep(ms) {
  return new Promise(function (resolve) { setTimeout(resolve, ms); });
}

/**
 * 把浏览器/WebView 的原生录音错误翻译成可操作的中文提示。
 * Android 首次按压最常见的 "Could not start audio source" 属于 NotReadableError，
 * 多是音频设备未就绪或被其它应用占用，原样抛给用户完全看不懂。
 */
function explainMediaError(err) {
  var name = (err && err.name) || '';
  var raw = (err && err.message) || '';
  var msg;
  if (name === 'NotAllowedError' || name === 'SecurityError' || /permission/i.test(raw)) {
    msg = '麦克风权限未授予：请在系统设置里允许本应用录音后重试';
  } else if (name === 'NotReadableError' || /could not start audio source|TrackStartError/i.test(raw)) {
    msg = '麦克风启动失败：可能被其它应用占用（通话/录音/语音助手），关掉后重试；仍不行请重启手机';
  } else if (name === 'OverconstrainedError' || name === 'ConstraintNotSatisfiedError') {
    msg = '当前设备的麦克风不支持所需音频参数，请重试';
  } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    msg = '未检测到麦克风设备';
  } else if (name === 'AbortError') {
    msg = '麦克风启动被系统中断，请重试';
  } else {
    msg = '无法启动麦克风：' + (raw || name || '未知错误');
  }
  var e = new Error(msg);
  e.name = name || 'MediaError';
  e.cause = err;
  return e;
}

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

  /**
   * 首次调用会申请麦克风权限；重复调用只确保上下文处于运行态。
   *
   * 1.6.15 修掉两个 Android 上的坑：
   * 1) 旧逻辑只要 this.ctx 存在就 return。首次 getUserMedia 失败后 ctx 已建好、stream 为空，
   *    下次按压会被误判为「已就绪」，于是再也拿不到麦克风——改为 ready && stream 双条件并清残骸。
   * 2) 强指定 sampleRate=16000 时，部分设备底层 AudioRecord 起不来，
   *    抛 NotReadableError「Could not start audio source」。改用系统默认采样率，交给 worklet 重采样。
   */
  async prepare() {
    if (this.ready && this.ctx && this.stream) {
      if (this.ctx.state === 'suspended') {
        try { await this.ctx.resume(); } catch (_) { /* ignore */ }
      }
      return;
    }
    if (!this.supported) {
      throw new Error('当前环境不支持音频采集（需要 HTTPS 或 App 容器）');
    }

    // 上一次失败可能留下半成品，先清干净再重来
    await this.cleanupPartial();

    // HBuilderX 5+App 里 getUserMedia 不一定拉起系统授权，先主动申请
    await this.requestPermission();

    const Ctx = window.AudioContext || window.webkitAudioContext;
    this.ctx = new Ctx({ latencyHint: 'interactive' });
    if (this.ctx.state === 'suspended') {
      try { await this.ctx.resume(); } catch (_) { /* ignore */ }
    }

    await this.loadWorklet();

    this.stream = await this.openStream();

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

  /** 主动向 Android 申请录音权限（仅 5+App 容器内生效；浏览器里直接跳过） */
  async requestPermission() {
    try {
      if (typeof plus === 'undefined' || !plus.android) return;
      var activity = plus.android.runtimeMainActivity();
      if (!activity) return;
      var granted = activity.checkCallingOrSelfPermission('android.permission.RECORD_AUDIO');
      if (granted === 0) return;   // PackageManager.PERMISSION_GRANTED
      await new Promise(function (resolve) {
        plus.android.requestPermissions(
          ['android.permission.RECORD_AUDIO', 'android.permission.MODIFY_AUDIO_SETTINGS'],
          function () { resolve(); },
          function () { resolve(); }
        );
      });
      await sleep(150);
    } catch (_) { /* 非 App 环境或接口不可用：交给 getUserMedia 自己处理 */ }
  }

  /**
   * 打开麦克风。先按理想参数请求；失败（Android 首次常见 NotReadableError）则
   * 等设备释放后用最低约束再试一次。权限被拒直接抛，不做无意义重试。
   */
  async openStream() {
    var full = {
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      video: false,
    };
    var minimal = { audio: true, video: false };
    try {
      return await navigator.mediaDevices.getUserMedia(full);
    } catch (err) {
      if (err && (err.name === 'NotAllowedError' || err.name === 'SecurityError')) {
        throw explainMediaError(err);
      }
      await sleep(450);
      try {
        return await navigator.mediaDevices.getUserMedia(minimal);
      } catch (err2) {
        throw explainMediaError(err2);
      }
    }
  }

  /** 清掉上一次失败留下的半成品（ctx / stream / node），避免下次误判为已就绪 */
  async cleanupPartial() {
    this.stop();
    try { if (this.stream) this.stream.getTracks().forEach(function (t) { t.stop(); }); } catch (_) { /* ignore */ }
    try { if (this.source) this.source.disconnect(); } catch (_) { /* ignore */ }
    try { if (this.node) this.node.disconnect(); } catch (_) { /* ignore */ }
    try { if (this.sink) this.sink.disconnect(); } catch (_) { /* ignore */ }
    try { if (this.ctx) await this.ctx.close(); } catch (_) { /* ignore */ }
    this.stream = null;
    this.source = null;
    this.node = null;
    this.sink = null;
    this.ctx = null;
    this.ready = false;
    this.active = false;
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
    await this.cleanupPartial();
  }
}

  window.AudioCapture = AudioCapture;
})();

