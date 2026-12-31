import SwiftUI

/// 频道 + 昵称 + 口令 的填写页
struct ConfigView: View {
    @EnvironmentObject var app: AppState
    @State private var tip: String = ""
    @State private var showPin = false

    private var appVersionText: String {
        let v = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "?"
        let b = Bundle.main.infoDictionary?["CFBundleVersion"] as? String ?? "?"
        return "v" + v + " (build " + b + ")"
    }

    var body: some View {
        NavigationStack {
            Form {
                Section(header: Text("服务器")) {
                    TextField("http://NAS_IP:28088", text: $app.server)
                        .keyboardType(.URL)
                        .autocapitalization(.none)
                        .disableAutocorrection(true)
                    Text("填飞牛 NAS 的地址与端口，App 支持 http/ws，无需证书")
                        .font(.caption2).foregroundColor(.secondary)
                }

                Section(header: Text("频道")) {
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

                Section(header: Text("昵称")) {
                    TextField("别人看到的名字", text: $app.nick)
                }

                Section {
                    Button(action: enter) {
                        HStack {
                            Spacer()
                            Text("进入频道").bold()
                            Spacer()
                        }
                    }
                    .disabled(app.nick.trimmingCharacters(in: .whitespaces).isEmpty)
                }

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
    }

    private func enter() {
        let server = app.server.trimmingCharacters(in: .whitespaces)
        guard WalkieClient.wsURL(from: server) != nil else {
            tip = "服务器地址格式不正确"
            return
        }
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
