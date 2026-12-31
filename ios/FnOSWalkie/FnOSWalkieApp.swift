import SwiftUI

@main
struct FnOSWalkieApp: App {
    @StateObject private var app = AppState()

    var body: some Scene {
        WindowGroup {
            RootView()
                .environmentObject(app)
                .onAppear {
                    AudioEngine.shared.prepareSession()
                }
        }
    }
}

/// 最近进入过的频道（本机持久化，用于首页卡片与重新连接）
struct RecentRoom: Codable, Identifiable, Equatable {
    var id: String
    var name: String
    var pin: String
}

/// 全局持久化配置（服务器地址、频道、昵称、口令）
final class AppState: ObservableObject {
    @Published var server: String {
        didSet { UserDefaults.standard.set(server, forKey: "server") }
    }
    @Published var channel: String {
        didSet { UserDefaults.standard.set(channel, forKey: "channel") }
    }
    /// 频道显示名。channel 存的是进房用的真实 id（可能是 znudcc 这种），
    /// 界面标题要用名字（DM112021），两者必须分开。
    @Published var channelName: String {
        didSet { UserDefaults.standard.set(channelName, forKey: "channelName") }
    }
    @Published var nick: String {
        didSet { UserDefaults.standard.set(nick, forKey: "nick") }
    }
    @Published var pin: String {
        didSet { UserDefaults.standard.set(pin, forKey: "pin") }
    }
    /// 是否已进入频道
    @Published var inChannel = false
    /// 与服务器的连接状态（首页显示用；真正断开由 disconnectHook 执行）
    @Published var isConnected = false
    /// 频道页注册的断开动作，首页「断开连接」调用它
    var disconnectHook: (() -> Void)?

    func disconnect() {
        disconnectHook?()
        isConnected = false
        disconnectHook = nil
    }
    /// 最近进入过的频道，最近的排最前（公共频道不记录）
    @Published var recentRooms: [RecentRoom] = []

    init() {
        let d = UserDefaults.standard
        server = d.string(forKey: "server") ?? "http://192.168.1.100:28088"
        channel = d.string(forKey: "channel") ?? "main"
        channelName = d.string(forKey: "channelName") ?? ""
        nick = d.string(forKey: "nick") ?? ""
        pin = d.string(forKey: "pin") ?? ""
        if nick.isEmpty {
            nick = "iPhone-" + String(Int.random(in: 100...999))
        }
        recentRooms = AppState.loadRecent()
    }

    /// 记住进入过的频道；内置公共频道不记录，最多保留 8 条
    func rememberRoom(id: String, name: String, pin: String) {
        let trimmed = id.trimmingCharacters(in: .whitespaces)
        guard !trimmed.isEmpty, trimmed != "main" else { return }
        var list = recentRooms.filter { $0.id != trimmed }
        list.insert(RecentRoom(id: trimmed, name: name.isEmpty ? trimmed : name, pin: pin), at: 0)
        if list.count > 8 { list = Array(list.prefix(8)) }
        recentRooms = list
        saveRecent()
    }

    func removeRecentRoom(id: String) {
        recentRooms.removeAll { $0.id == id }
        saveRecent()
    }

    private func saveRecent() {
        if let data = try? JSONEncoder().encode(recentRooms) {
            UserDefaults.standard.set(data, forKey: "recentRooms")
        }
    }

    private static func loadRecent() -> [RecentRoom] {
        guard let data = UserDefaults.standard.data(forKey: "recentRooms"),
              let list = try? JSONDecoder().decode([RecentRoom].self, from: data) else {
            return []
        }
        return list
    }
}

struct RootView: View {
    @EnvironmentObject var app: AppState

    var body: some View {
        Group {
            if app.inChannel {
                ChannelView()
                    .transition(.opacity)
            } else {
                ConfigView()
                    .transition(.opacity)
            }
        }
        .animation(.easeInOut(duration: 0.2), value: app.inChannel)
    }
}
