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

/// 全局持久化配置（服务器地址、频道、昵称、口令）
final class AppState: ObservableObject {
    @Published var server: String {
        didSet { UserDefaults.standard.set(server, forKey: "server") }
    }
    @Published var channel: String {
        didSet { UserDefaults.standard.set(channel, forKey: "channel") }
    }
    @Published var nick: String {
        didSet { UserDefaults.standard.set(nick, forKey: "nick") }
    }
    @Published var pin: String {
        didSet { UserDefaults.standard.set(pin, forKey: "pin") }
    }
    /// 是否已进入频道
    @Published var inChannel = false

    init() {
        let d = UserDefaults.standard
        server = d.string(forKey: "server") ?? "http://192.168.1.100:28088"
        channel = d.string(forKey: "channel") ?? "public"
        nick = d.string(forKey: "nick") ?? ""
        pin = d.string(forKey: "pin") ?? ""
        if nick.isEmpty {
            nick = "iPhone-" + String(Int.random(in: 100...999))
        }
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
