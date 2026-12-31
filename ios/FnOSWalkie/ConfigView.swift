import SwiftUI

/// 首页：快速进入卡片（公共频道 + 最近进入过的频道）+ 服务器/昵称配置
struct ConfigView: View {
    @EnvironmentObject var app: AppState
    @State private var tip: String = ""
    @State private var showPin = false
    /// 待输入口令的频道（点击卡片时若没记住口令就弹这个）
    @State private var pinSheetRoom: RecentRoom?
    @State private var pinDraft = ""

    private var appVersionText: String {
        let v = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "?"
        let b = Bundle.main.infoDictionary?["CFBundleVersion"] as? String ?? "?"
        return "v" + v + " (build " + b + ")"
    }

    var body: some View {
        NavigationStack {
            Form {
                connectionSection
                quickSection
                reconnectSection
                serverSection
                channelSection
                nickSection
                enterSection

                if !tip.isEmpty {
                    Section { Text(tip).font(.footnote).foregroundColor(.red) }
                }

                Section(footer: Text("切到其它 App 或锁屏后仍可继续通话（前台服务式后台音频）。本 App 不做被系统杀掉后的来电唤醒。")) {
                    EmptyView()
                }

                Section {
                    HStack {
                        Spacer()
                        Text(appVersionText)
                            .font(.footnote)
                            .foregroundColor(.secondary)
                        Spacer()
                    }
                }
                .listRowBackground(Color.clear)
            }
            .navigationTitle("飞牛对讲机")
            .navigationBarTitleDisplayMode(.inline)
            .scrollContentBackground(.hidden)
        }
        .background(Color(.systemGroupedBackground).ignoresSafeArea())
        .sheet(item: $pinSheetRoom) { room in
            pinSheet(room)
        }
    }

    // MARK: 快速进入

    private var quickSection: some View {
        Section(header: Text("快速进入"),
                footer: Text("点卡片直接进。需要口令的频道第一次会弹窗输入，之后会记住，再点就直接进。")) {
            Button {
                quickEnter(id: "main", name: "公共频道", pin: "")
            } label: {
                roomRow(name: "公共频道", subtitle: "内置频道 · 无需口令", icon: "megaphone.fill")
            }

            ForEach(app.recentRooms) { room in
                Button {
                    if room.pin.isEmpty {
                        pinDraft = ""
                        pinSheetRoom = room
                    } else {
                        quickEnter(id: room.id, name: room.name, pin: room.pin)
                    }
                } label: {
                    roomRow(name: room.name,
                            subtitle: room.id + (room.pin.isEmpty ? " · 进入时需填口令" : " · 已记住口令"),
                            icon: "clock.arrow.circlepath")
                }
            }
            .onDelete { offsets in
                offsets.map { app.recentRooms[$0].id }.forEach { app.removeRecentRoom(id: $0) }
            }
        }
    }

    private func roomRow(name: String, subtitle: String, icon: String) -> some View {
        HStack(spacing: 12) {
            Image(systemName: icon)
                .font(.title3)
                .frame(width: 30)
                .foregroundColor(.accentColor)
            VStack(alignment: .leading, spacing: 2) {
                Text(name).foregroundColor(.primary)
                Text(subtitle).font(.caption2).foregroundColor(.secondary)
            }
            Spacer()
            Image(systemName: "chevron.right")
                .font(.caption)
                .foregroundColor(.secondary)
        }
        .padding(.vertical, 2)
    }

    // MARK: 服务器连接

    private var connectionSection: some View {
        Section(header: Text("服务器连接"),
                footer: Text(app.isConnected
                             ? "当前与服务器保持连接。断开后停止收发，需要时点下面的「重新连接」。"
                             : "当前未连接服务器，进入频道时会自动连接。")) {
            HStack(spacing: 8) {
                Circle()
                    .fill(app.isConnected ? Color.green : Color.gray.opacity(0.4))
                    .frame(width: 8, height: 8)
                Text(app.isConnected ? "已连接" : "未连接")
                Spacer()
                Button("断开连接") { app.disconnect() }
                    .disabled(!app.isConnected)
            }
        }
    }

    // MARK: 重新连接

    private var reconnectSection: some View {
        Section(footer: Text(app.recentRooms.first.map { "将用上次的口令重进「\($0.name)」" } ?? "还没有连接记录，先选个频道进入一次")) {
            Button {
                reconnect()
            } label: {
                HStack {
                    Image(systemName: "arrow.clockwise")
                    Text("重新连接")
                    Spacer()
                    Text(app.recentRooms.first?.name ?? "上次的频道")
                        .font(.caption)
                        .foregroundColor(.secondary)
                }
            }
            .disabled(app.recentRooms.isEmpty)
        }
    }

    // MARK: 服务器 / 频道 / 昵称

    private var serverSection: some View {
        Section(header: Text("服务器")) {
            TextField("http://NAS_IP:28088", text: $app.server)
                .keyboardType(.URL)
                .autocapitalization(.none)
                .disableAutocorrection(true)
            Text("填飞牛 NAS 的地址与端口，App 支持 http/ws，无需证书")
                .font(.caption2).foregroundColor(.secondary)
        }
    }

    private var channelSection: some View {
        Section(header: Text("手动进入")) {
            TextField("频道名或频道 ID，如 DM112021", text: $app.channel)
                .autocapitalization(.none)
                .disableAutocorrection(true)
            Text("填频道名或频道 ID 都能进；不确定就在网页端大厅卡片上看名字")
                .font(.caption2).foregroundColor(.secondary)
            HStack {
                if showPin {
                    TextField("频道口令（无口令可留空）", text: $app.pin)
                        .autocapitalization(.none)
                        .disableAutocorrection(true)
                } else {
                    SecureField("频道口令（无口令可留空）", text: $app.pin)
                }
                Button(showPin ? "隐藏" : "显示") { showPin.toggle() }
                    .font(.caption)
            }
        }
    }

    private var nickSection: some View {
        Section(header: Text("昵称")) {
            TextField("别人看到的名字", text: $app.nick)
        }
    }

    private var enterSection: some View {
        Section {
            Button(action: enterManually) {
                HStack {
                    Spacer()
                    Text("进入频道").bold()
                    Spacer()
                }
            }
            .disabled(app.nick.trimmingCharacters(in: .whitespaces).isEmpty)
        }
    }

    // MARK: 口令弹窗

    private func pinSheet(_ room: RecentRoom) -> some View {
        NavigationStack {
            Form {
                Section(header: Text(room.name)) {
                    SecureField("频道口令（无口令可留空）", text: $pinDraft)
                        .autocapitalization(.none)
                        .disableAutocorrection(true)
                    Text("填一次就会记住，下次点卡片直接进。填错可在频道页退出后重来。")
                        .font(.caption2).foregroundColor(.secondary)
                }
                Section {
                    Button {
                        let p = pinDraft
                        pinSheetRoom = nil
                        quickEnter(id: room.id, name: room.name, pin: p)
                    } label: {
                        HStack {
                            Spacer()
                            Text("进入频道").bold()
                            Spacer()
                        }
                    }
                }
            }
            .navigationTitle("输入口令")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("取消") { pinSheetRoom = nil }
                }
            }
        }
        .presentationDetents([.medium])
    }

    // MARK: 动作

    private func checkServer() -> Bool {
        let server = app.server.trimmingCharacters(in: .whitespaces)
        guard WalkieClient.wsURL(from: server) != nil else {
            tip = "服务器地址格式不正确"
            return false
        }
        return true
    }

    /// 点卡片进入：把频道与口令写回 app，再走统一的进入流程
    private func quickEnter(id: String, name: String, pin: String) {
        guard checkServer() else { return }
        app.channel = id.isEmpty ? name : id
        app.channelName = name.isEmpty ? app.channel : name
        app.pin = pin
        enter()
    }

    /// 重新连接：优先用上次进过的频道，没有就用当前表单内容
    private func reconnect() {
        guard checkServer() else { return }
        if app.nick.trimmingCharacters(in: .whitespaces).isEmpty {
            tip = "请填写昵称"
            return
        }
        if let last = app.recentRooms.first {
            quickEnter(id: last.id, name: last.name, pin: last.pin)
        } else {
            enter()
        }
    }

    /// 手动输入频道后进入：把输入值当作显示名（服务端返回 room.name 后会覆盖成准确名字）
    private func enterManually() {
        app.channelName = app.channel
        enter()
    }

    private func enter() {
        guard checkServer() else { return }
        if app.nick.trimmingCharacters(in: .whitespaces).isEmpty {
            tip = "请填写昵称"
            return
        }
        tip = ""
        AudioEngine.shared.requestPermission { ok in
            if ok {
                app.inChannel = true
            } else {
                tip = "麦克风权限被拒绝，请到 设置 → 对讲机 打开"
            }
        }
    }
}
