import SwiftUI
import AVFoundation

/// 频道内页面：顶部状态 + 「说话 / 消息」两个 Tab
/// 说话页：成员条 + 圆形按住说话按钮；消息页：消息列表 + 输入框
struct ChannelView: View {
    @EnvironmentObject var app: AppState
    @StateObject private var vm = ChannelViewModel()
    @State private var draft = ""
    /// 0 = 说话，1 = 消息
    @State private var tab = 0

    var body: some View {
        VStack(spacing: 10) {
            header

            // 成员进出横幅
            if let banner = vm.banner {
                Text(banner.text)
                    .font(.footnote)
                    .foregroundColor(banner.isLeave ? Color.orange : Color.blue)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 8)
                    .background((banner.isLeave ? Color.orange : Color.blue).opacity(0.12))
                    .cornerRadius(10)
                    .padding(.horizontal, 12)
                    .transition(.move(edge: .top).combined(with: .opacity))
            }

            talkerBar

            Picker("", selection: $tab) {
                Text("说话").tag(0)
                Text("消息").tag(1)
            }
            .pickerStyle(.segmented)
            .padding(.horizontal, 16)

            if tab == 0 {
                membersBar
                Spacer(minLength: 0)
                pttButton
                Spacer(minLength: 0)
                Text("按住圆钮说话，松开发送")
                    .font(.caption2)
                    .foregroundColor(.secondary)
                    .padding(.bottom, 16)
            } else {
                messageList
                composer
            }
        }
        .padding(.top, 8)
        .background(Color(.systemGroupedBackground).ignoresSafeArea())
        .onAppear { vm.start(app: app) }
        .onDisappear { vm.stop() }
    }

    // MARK: 顶部

    private var header: some View {
        HStack {
            VStack(alignment: .leading, spacing: 2) {
                Text(app.channelName.isEmpty ? app.channel : app.channelName).font(.headline)
                Text("在线 \(vm.members.count) 人").font(.caption2).foregroundColor(.secondary)
            }
            Spacer()
            HStack(spacing: 6) {
                Button {
                    vm.disconnect()
                    app.inChannel = false
                } label: {
                    Label("断开", systemImage: "wifi.slash")
                        .font(.subheadline)
                }
                .buttonStyle(.bordered)

                Button {
                    vm.leave()
                    app.inChannel = false
                } label: {
                    Label("退出", systemImage: "rectangle.portrait.and.arrow.right")
                        .font(.subheadline)
                }
                .buttonStyle(.bordered)
                .tint(.red)
            }
        }
        .padding(.horizontal, 16)
    }

    /// 谁在说话：自己说话时也显示自己的名字（服务端不再回推给自己的 talker 事件，本地补上）
    private var talkerBar: some View {
        HStack(spacing: 8) {
            Circle()
                .fill(vm.talker == nil ? Color.gray.opacity(0.4) : Color.green)
                .frame(width: 8, height: 8)
            Text(vm.talkerText)
                .font(.footnote)
                .foregroundColor(vm.talker == nil ? .secondary : .primary)
            Spacer()
            Text(vm.statusText).font(.caption2).foregroundColor(.secondary)
        }
        .padding(.horizontal, 16)
    }

    private var membersBar: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(vm.members) { m in
                    Text(m.id == vm.me?.id ? "\(m.name)（我）" : m.name)
                        .font(.caption)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 5)
                        .background(m.id == vm.talker?.id ? Color.green.opacity(0.25) : Color(.secondarySystemBackground))
                        .cornerRadius(12)
                }
            }
            .padding(.horizontal, 16)
        }
    }

    // MARK: 消息

    private var messageList: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 6) {
                    ForEach(vm.lines) { line in
                        lineView(line).id(line.id)
                    }
                }
                .padding(.horizontal, 16)
            }
            .onChange(of: vm.lines.count) { _ in
                if let last = vm.lines.last { withAnimation { proxy.scrollTo(last.id, anchor: .bottom) } }
            }
        }
        .frame(maxHeight: .infinity)
    }

    @ViewBuilder
    private func lineView(_ line: ChatLine) -> some View {
        switch line.kind {
        case .system, .join, .leave:
            Text(line.text)
                .font(.caption2)
                .foregroundColor(.secondary)
                .frame(maxWidth: .infinity, alignment: .center)
        case .mine:
            HStack {
                Spacer()
                Text(line.text)
                    .padding(8)
                    .background(Color.blue.opacity(0.85))
                    .foregroundColor(.white)
                    .cornerRadius(10)
            }
        case .other:
            VStack(alignment: .leading, spacing: 2) {
                Text(line.who).font(.caption2).foregroundColor(.secondary)
                Text(line.text)
                    .padding(8)
                    .background(Color(.secondarySystemBackground))
                    .cornerRadius(10)
            }
        }
    }

    private var composer: some View {
        HStack(spacing: 8) {
            TextField("发条文字消息…", text: $draft)
                .textFieldStyle(.roundedBorder)
            Button("发送") {
                let t = draft.trimmingCharacters(in: .whitespaces)
                guard !t.isEmpty else { return }
                vm.sendText(t)
                draft = ""
            }
            .disabled(draft.trimmingCharacters(in: .whitespaces).isEmpty)
        }
        .padding(.horizontal, 16)
        .padding(.bottom, 8)
    }

    // MARK: 按住说话（圆形）

    private var pttButton: some View {
        ZStack {
            Circle()
                .fill(vm.pressing ? Color.green : Color.blue)
                .frame(width: 150, height: 150)
                .shadow(color: (vm.pressing ? Color.green : Color.blue).opacity(0.35), radius: 16, y: 6)
            VStack(spacing: 8) {
                Image(systemName: vm.pressing ? "waveform" : "mic.fill")
                    .font(.system(size: 32, weight: .semibold))
                Text(vm.pressing ? "松开结束" : "按住说话")
                    .font(.headline)
            }
            .foregroundColor(.white)
        }
        .scaleEffect(vm.pressing ? 1.06 : 1.0)
        .animation(.easeOut(duration: 0.12), value: vm.pressing)
        .gesture(
            DragGesture(minimumDistance: 0)
                .onChanged { _ in
                    if !vm.pressing { vm.beginTalk() }
                }
                .onEnded { _ in vm.endTalk() }
        )
    }
}

// MARK: - 视图模型

struct Banner {
    let text: String
    let isLeave: Bool
}

final class ChannelViewModel: ObservableObject {
    @Published var members: [Peer] = []
    @Published var lines: [ChatLine] = []
    @Published var talker: Peer?
    @Published var me: Peer?
    @Published var pressing = false
    @Published var banner: Banner?
    @Published var statusText = "连接中…"

    /// 说话者提示文案：自己说话时也显示名字，而不是「当前无人说话」
    var talkerText: String {
        guard let t = talker else { return "当前无人说话" }
        return "\(t.name) 正在说话"
    }

    private let client = WalkieClient()
    private var app: AppState?
    private var bannerTimer: Timer?
    private var pingTimer: Timer?
    private var joined = false

    func start(app: AppState) {
        guard self.app == nil else { return }
        self.app = app

        client.onJoined = { [weak self] me, members in
            guard let self = self else { return }
            self.me = me
            self.members = members
            self.joined = true
            self.statusText = "已连接"
            AudioEngine.shared.start()
            AudioEngine.shared.onFrame = { [weak self] pcm in
                self?.client.sendAudio(pcm)
            }
            self.startPing()
        }
        client.onRoom = { [weak self] id, name in
            // 服务端确认的真实 id 才可靠（用户可能填的是频道名），记下来给首页卡片用
            guard let self = self, let app = self.app else { return }
            app.rememberRoom(id: id, name: name, pin: app.pin)
            // 服务端确认的房间名最准，标题以它为准（不要再显示 id）
            app.channelName = name
        }
        client.onPeers = { [weak self] list in self?.members = list }
        client.onTalker = { [weak self] p in
            self?.talker = p
            // 对方开始说话时确保扬声器通路活跃
            if p != nil { AudioEngine.shared.prepareSession() }
        }
        client.onSys = { [weak self] line in
            guard let self = self else { return }
            self.lines.append(line)
            if line.kind == .leave || line.kind == .join {
                self.showBanner(line.text, isLeave: line.kind == .leave)
            }
        }
        client.onText = { [weak self] peer, text in
            guard let self = self else { return }
            // 服务端会把消息回显给发送者，自己发的已经在本地追加过，跳过避免重复
            if let me = self.me, peer.id == me.id { return }
            self.lines.append(ChatLine(kind: .other, who: peer.name, text: text))
        }
        client.onAudio = { frame in
            AudioEngine.shared.play(frame)
        }
        client.onError = { [weak self] msg in
            guard let self = self else { return }
            // 没抢到发言权（别人在说）等情况：立刻收回本地的「我在说话」显示
            if self.pressing { self.pressing = false }
            if self.talker?.id == self.me?.id { self.talker = nil }
            self.statusText = msg
            self.lines.append(ChatLine(kind: .system, who: "", text: msg))
            // 口令错误/频道不存在/人数已满：自动退回配置页
            if msg.contains("口令") || msg.contains("不存在") || msg.contains("已满") {
                let appRef = self.app
                self.leave()
                appRef?.inChannel = false
            }
        }
        client.onClosed = { [weak self] reason in
            guard let self = self else { return }
            self.statusText = reason
            self.joined = false
            AudioEngine.shared.stop()
        }

        if client.connect(server: app.server) {
            client.join(name: app.nick, room: app.channel, pin: app.pin)
            statusText = "正在加入…"
        } else {
            statusText = "服务器地址无效"
        }
    }

    func stop() {
        pingTimer?.invalidate(); pingTimer = nil
        bannerTimer?.invalidate(); bannerTimer = nil
        AudioEngine.shared.onFrame = nil
        AudioEngine.shared.stop()
        client.close()
        app = nil
    }

    /// 退出频道：先停采集与播放，再通知服务端，确保之后不再收音/出声
    func leave() {
        pressing = false
        AudioEngine.shared.onFrame = nil
        AudioEngine.shared.stop()
        AudioEngine.shared.flush()
        if joined { client.leave() }
        joined = false
        stop()
    }

    /// 断开连接：不发 leave，直接关掉 WebSocket 并停掉音频，比「退出频道」更彻底
    func disconnect() {
        pressing = false
        AudioEngine.shared.onFrame = nil
        AudioEngine.shared.stop()
        AudioEngine.shared.flush()
        joined = false
        statusText = "已断开"
        stop()
    }

    func sendText(_ text: String) {
        client.sendText(text)
        lines.append(ChatLine(kind: .mine, who: me?.name ?? "", text: text))
    }

    func beginTalk() {
        guard !pressing else { return }
        pressing = true
        // 服务端广播 talker 时会排除发言者自己（其余人收到后才显示），
        // 所以这里本地先把说话者置为自己，保证按下即显示「xxx 正在说话」；
        // 若被服务端拒绝，onError 会把状态收回去。
        if let me = me { talker = me }
        client.startTalk()
    }

    func endTalk() {
        guard pressing else { return }
        pressing = false
        if talker?.id == me?.id { talker = nil }
        client.stopTalk()
    }

    private func showBanner(_ text: String, isLeave: Bool) {
        banner = Banner(text: text, isLeave: isLeave)
        bannerTimer?.invalidate()
        bannerTimer = Timer.scheduledTimer(withTimeInterval: 3.2, repeats: false) { [weak self] _ in
            DispatchQueue.main.async { self?.banner = nil }
        }
    }

    private func startPing() {
        pingTimer?.invalidate()
        pingTimer = Timer.scheduledTimer(withTimeInterval: 20, repeats: true) { [weak self] _ in
            self?.client.send(["t": "ping"])
        }
    }
}
