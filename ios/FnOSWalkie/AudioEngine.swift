import Foundation
import AVFoundation

/// 采集 16kHz / 单声道 / Int16 PCM（每 1280 样本回调一次），并负责播放对端 PCM
final class AudioEngine {

    static let shared = AudioEngine()

    static let sampleRate: Double = 16000
    static let frameSamples: Int = 1280            // 80ms
    private static let frameBytes = frameSamples * 2

    var onFrame: ((Data) -> Void)?

    private let engine = AVAudioEngine()
    private let playerNode = AVAudioPlayerNode()
    private var converter: AVAudioConverter?
    private var outFormat: AVAudioFormat?
    private var playFormat: AVAudioFormat?
    private var pending = Data()
    private var running = false
    private var attached = false

    private init() {}

    // MARK: - 会话

    /// 配置为「可后台继续」的语音会话：切到其它 App、锁屏后仍可收发
    func prepareSession() {
        let s = AVAudioSession.sharedInstance()
        do {
            try s.setCategory(.playAndRecord,
                              mode: .voiceChat,
                              options: [.allowBluetooth, .allowBluetoothA2DP, .defaultToSpeaker])
            try s.setPreferredSampleRate(16000)
            try s.setPreferredIOBufferDuration(0.02)
            try s.setActive(true)
        } catch {
            NSLog("[Audio] session 配置失败: \(error.localizedDescription)")
        }
    }

    func requestPermission(_ done: @escaping (Bool) -> Void) {
        // iOS 17 起 AVAudioSession.requestRecordPermission 已废弃，改用 AVAudioApplication
        if #available(iOS 17.0, *) {
            AVAudioApplication.requestRecordPermission { ok in
                DispatchQueue.main.async { done(ok) }
            }
        } else {
            AVAudioSession.sharedInstance().requestRecordPermission { ok in
                DispatchQueue.main.async { done(ok) }
            }
        }
    }

    // MARK: - 启动 / 停止

    func start() {
        guard !running else { return }
        prepareSession()

        guard let out = AVAudioFormat(commonFormat: .pcmFormatInt16,
                                      sampleRate: Self.sampleRate,
                                      channels: 1,
                                      interleaved: true),
              let play = AVAudioFormat(standardFormatWithSampleRate: Self.sampleRate,
                                       channels: 1) else {
            NSLog("[Audio] 无法创建 16k 格式")
            return
        }
        outFormat = out
        playFormat = play

        let input = engine.inputNode
        let inFormat = input.outputFormat(forBus: 0)
        guard inFormat.sampleRate > 0, inFormat.channelCount > 0 else {
            NSLog("[Audio] 输入格式不可用")
            return
        }
        converter = AVAudioConverter(from: inFormat, to: out)

        // 播放节点：重复 attach 会抛异常，只接一次
        if !attached {
            engine.attach(playerNode)
            engine.connect(playerNode, to: engine.mainMixerNode, format: play)
            attached = true
        }

        // 采集：先清掉可能残留的 tap，否则重复安装会抛异常
        input.removeTap(onBus: 0)
        input.installTap(onBus: 0, bufferSize: 4096, format: inFormat) { [weak self] buf, _ in
            self?.handleInput(buf)
        }

        do {
            try engine.start()
            playerNode.play()
            running = true
        } catch {
            NSLog("[Audio] 引擎启动失败: \(error.localizedDescription)")
            input.removeTap(onBus: 0)
        }
    }

    func stop() {
        guard running else { return }
        running = false
        engine.inputNode.removeTap(onBus: 0)
        playerNode.stop()
        engine.stop()
        if attached {
            engine.detach(playerNode)
            attached = false
        }
        converter = nil
        pending.removeAll()
        // 保持 session 活跃一小会儿，避免刚退出就被系统挂起；真正断连时由系统回收
    }

    /// 清空播放队列（退出频道时调用，确保不再出声）
    func flush() {
        playerNode.stop()
        if running { playerNode.play() }
    }

    // MARK: - 采集

    private func handleInput(_ buffer: AVAudioPCMBuffer) {
        guard let converter = converter, let outFormat = outFormat else { return }
        let ratio = outFormat.sampleRate / buffer.format.sampleRate
        let capacity = AVAudioFrameCount(Double(buffer.frameLength) * ratio) + 64
        guard let outBuf = AVAudioPCMBuffer(pcmFormat: outFormat, frameCapacity: capacity) else { return }

        var consumed = false
        var err: NSError?
        converter.convert(to: outBuf, error: &err) { _, status in
            if consumed {
                status.pointee = .noDataNow
                return nil
            }
            consumed = true
            status.pointee = .haveData
            return buffer
        }
        if err != nil { return }
        guard outBuf.frameLength > 0, let ch = outBuf.int16ChannelData else { return }

        let bytes = Int(outBuf.frameLength) * 2
        pending.append(Data(bytes: ch[0], count: bytes))

        // 按 1280 样本（2560 字节）切片发送
        while pending.count >= Self.frameBytes {
            let slice = pending.prefix(Self.frameBytes)
            pending.removeFirst(Self.frameBytes)
            onFrame?(Data(slice))
        }
    }

    // MARK: - 播放

    /// 收到一帧二进制音频：[0]=type [1]=保留 [2..3]=seq [4..]=PCM
    func play(_ frame: Data) {
        guard frame.count > 4, frame[0] == 0x01 else { return }
        let pcm = frame.subdata(in: 4..<frame.count)
        guard pcm.count >= 2, let format = playFormat else { return }

        let frames = AVAudioFrameCount(pcm.count / 2)
        guard let buf = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: frames) else { return }
        buf.frameLength = frames

        // playFormat 是 float32，需要把 int16 归一化后写入
        pcm.withUnsafeBytes { raw in
            guard let src = raw.bindMemory(to: Int16.self).baseAddress,
                  let dst = buf.floatChannelData?[0] else { return }
            for i in 0..<Int(frames) {
                dst[i] = Float(src[i]) / 32768.0
            }
        }

        playerNode.scheduleBuffer(buf, completionHandler: nil)
        if !playerNode.isPlaying { playerNode.play() }
    }
}
