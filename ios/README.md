# iOS 客户端（原生 SwiftUI）

原生 iOS 端，解决浏览器做不到的两件事：

1. **切到别的 App / 锁屏后仍能通话**（后台音频）
2. 屏幕常亮、无 Safari 地址栏，按住即说

> 明确**不做**：被系统杀掉后由推送唤醒（PushKit / CallKit）。App 退到后台可继续工作，但被系统回收或被用户手动划掉后不会再响。

## 一、如何打开工程

工程用 [XcodeGen](https://github.com/yonaskolb/XcodeGen) 的 `project.yml` 描述，避免手写 `.xcodeproj` 出错。

### 方式 A：有 XcodeGen（推荐）

```bash
brew install xcodegen        # 只装一次
cd ios
xcodegen generate            # 生成 FnOSWalkie.xcodeproj
open FnOSWalkie.xcodeproj
```

### 方式 B：没有 XcodeGen（手动建工程）

1. Xcode → File → New → Project → iOS App
2. Product Name 填 `FnOSWalkie`，Interface 选 **SwiftUI**，Language **Swift**
3. 删掉自动生成的 `ContentView.swift` 和 `<Name>App.swift`
4. 把 `ios/FnOSWalkie/` 下所有 `.swift` 拖进工程（勾选 Copy items if needed）
5. 用本目录的 `FnOSWalkie/Info.plist` 覆盖工程自带的（或在 Target → Info 里手工加下面两项）
   - `UIBackgroundModes` = `audio`  ← **后台通话的关键，缺了切走就没声**
   - `NSMicrophoneUsageDescription` = 需要使用麦克风进行实时语音对讲
6. Signing & Capabilities → 选自己的 Team（免费 Apple ID 也行，7 天有效期）

### 上真机

- 免费账号：Xcode 连 iPhone → Run，首次需在 iPhone「设置 → 通用 → VPN与设备管理」信任开发者证书，**7 天后过期需重装**
- 付费账号（$99/年）：可 Ad Hoc / TestFlight 分发，1 年有效

## 二、怎么连服务端

App 走的是 `ws://` 明文，**不需要 HTTPS 证书**（Info.plist 已放开 ATS）。

| 填写项 | 示例 | 说明 |
| --- | --- | --- |
| 服务器 | `http://192.168.1.100:28088` | 飞牛 NAS 的局域网 IP + 端口，EasyTier 的虚拟 IP 同样可以填 |
| 频道 | `public` | 与网页端同一个频道 ID，可以互通 |
| 口令 | 留空或频道口令 | 加密频道必须填 |
| 昵称 | 小王 | 别人看到的名字 |

端口默认 **28088**，服务端 `PORT` 环境变量改过就填改过的。

## 三、后台音频是怎么做到的

| 环节 | 实现 |
| --- | --- |
| 权限声明 | `Info.plist` → `UIBackgroundModes = audio` |
| 音频会话 | `AVAudioSession` category `.playAndRecord`、mode `.voiceChat`（自带回声消除）、`setActive(true)` |
| 采集 | `AVAudioEngine` inputNode tap → `AVAudioConverter` 转 16kHz 单声道 Int16 → 每 1280 样本（80ms）一帧发出 |
| 播放 | `AVAudioPlayerNode` 按 16kHz 调度，服务端转发即播 |
| 后台保持 | 有 audio 后台模式 + 活跃的音频会话，App 切到后台/锁屏不会被挂起，收发都继续 |

限制（系统层面，无法绕过）：

- 用户**手动上滑划掉** App → 进程结束，不再响（这就是"不需要被杀唤醒"的边界）
- 系统内存紧张时可被回收，回到前台需重连（代码已做断线提示，重进频道即可）
- 来电/其它 App 抢占音频时，会话会被打断，结束后自动恢复

## 四、与服务端的协议（与网页端完全一致）

```text
WS 连接：ws://<host>:<port>/ws

文本（JSON）上行：
  {t:"join", name, room, pin}
  {t:"leave"}
  {t:"ptt_start"} / {t:"ptt_stop"}
  {t:"msg", text}
  {t:"ping"}

文本下行：
  {t:"joined", room, you, members, talker, sampleRate, frameSize}
  {t:"peers", members}
  {t:"talker", id, name} / {t:"talker_end", id}
  {t:"sys", text, kind:"join"|"leave", name}
  {t:"msg", from:{id,name}, text}
  {t:"error", msg}

二进制（语音）：
  [0]=0x01  [1]=保留  [2..3]=序号 uint16LE  [4..]=PCM int16LE / 单声道 / 16kHz
```

## 五、文件说明

| 文件 | 作用 |
| --- | --- |
| `FnOSWalkieApp.swift` | 入口 + 全局配置持久化（服务器/频道/昵称/口令） |
| `WalkieClient.swift` | WebSocket 客户端，协议编解码 |
| `AudioEngine.swift` | 采集、重采样、分帧、播放、后台会话配置 |
| `ConfigView.swift` | 服务器与频道填写页 |
| `ChannelView.swift` | 频道页：成员、说话者、消息、按住说话、退出频道 |
| `Info.plist` | 后台音频、麦克风、ATS 例外 |

## 六、退出频道

- 点右上角「退出频道」：先停采集与播放，再发 `{t:"leave"}`，本地清空并回配置页
- 退出后**不再收音、不再出声**，服务端也不再向本连接转发音频
- 其他人会立刻收到 `{t:"sys", kind:"leave"}`，页面顶部弹出「XXX 已退出频道」横幅，成员列表同步移除

## 七、已知限制

- 本工程**未在 Xcode 中编译验证**（开发环境为 Windows，无 macOS/Xcode）。如构建报错，把 Xcode 报错原文贴出来即可修复。
- 无 AppIcon 资源，Xcode 会有黄色警告，不影响运行。
- 后台长时间（数小时）保持可能受系统策略影响，建议关键场景同时保留网页端。
