import SwiftUI
import AVFoundation

/// 频道内页面：成员、说话者、消息、按住说话、退出
struct ChannelView: View {
    @EnvironmentObject var app: AppState
    @StateObject private var vm = ChannelViewModel()
    @State private var draft = ""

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

            // 谁的麦
            HStack(spacing: 8) {
                Circle()
                    .fill(vm.talker == nil ? Color.gray.opacity(0.4) : Color.green)
                    .frame(width: 8, height: 8)
                Text(vm.talker.map { "\($0.name) 正在说话" } ?? "当前无人说话")
                    .font(.footnote)
                    .foregroundColor(.secondary)
                Spacer()
                Text(vm.statusText).font(.caption2).foregroundColor(.secondary)
            }
            .padding(.horizontal, 16)

            membersBar
            messageList
            composer
            pttButton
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
                Text(app.channel).font(.headline)
                Text("在线 \(vm.members.count) 人").font(.caption2).foregroundColor(.secondary)
            }
            Spacer()
            Button {
                vm.leave()
                app.inChannel = false
            } label: {
                Label("退出频道", systemImage: "rectangle.portrait.and.arrow.right")
                    .font(.subheadline)
            }
            .buttonStyle(.bordered)
            .tint(.red)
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
    }

    // MARK: 按住说话

    private var pttButton: some View {
        Text(vm.pressing ? "松开结束" : "按住说话")
            .font(.headline)
            .foregroundColor(.white)
            .frame(maxWidth: .infinity)
            .frame(height: 64)
            .background(vm.pressing ? Color.green : Color.blue)
            .cornerRadius(18)
            .padding(.horizontal, 16)
            .padding(.bottom, 12)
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

    func sendText(_ text: String) {
        client.sendText(text)
        lines.append(ChatLine(kind: .mine, who: me?.name ?? "", text: text))
    }

    func beginTalk() {
        pressing = true
        client.startTalk()
    }

    func endTalk() {
        guard pressing else { return }
        pressing = false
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
