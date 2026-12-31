# 飞牛OS 对讲机（fnOS Walkie-Talkie）

以 **飞牛OS（fnOS）NAS 作为服务端**、手机浏览器作为终端的 **PTT 语音对讲系统**：按下按钮说话、松手收听，和真实对讲机的手感一致。

不需要公网 IP、不需要云服务器、不需要安装 App —— NAS 在家/在办公室跑一个容器，手机连上同一个网络，打开网址「添加到主屏幕」，就能当对讲机用。

```
   手机 A ─┐
           ├─ WebSocket（JSON 信令 + 二进制 PCM 音频）─→ 飞牛OS 服务端 ─→ 转发给同频道其他人
   手机 B ─┘
```

---

## 一、功能

| 功能 | 说明 |
| --- | --- |
| 按住说话（PTT） | 半双工，先到先得；同一频道同一时刻只有一个人在说 |
| 实时转发 | 16 kHz 单声道 16 bit PCM，80 ms 一帧，端到端延迟约 150~300 ms（局域网） |
| 频道管理 | 内置「公共频道」，可自建带口令频道；口令 scrypt 加盐存储，创建者凭管理密钥可改密/删房 |
| 在线成员 | 实时成员列表、谁在讲话高亮、进出频道提示 |
| 文字消息 | 不方便说话的场合发文字，与语音同频道 |
| PWA | 可「添加到主屏幕」，全屏运行、离线加载界面；频道内有可拖拽的浮动 PTT 球 |
| Android App | 系统级悬浮窗（任何界面之上按住说话），需自行构建 APK，见第五节 |
| iOS App | 原生 SwiftUI 工程（`ios/`），切到其它 App / 锁屏仍可通话，见第五节 |
| 退出频道 | 退出即停采集与播放，其他人页面顶部提示「XXX 已退出频道」，成员列表同步移除 |
| 公网对讲 | 支持公网 IP + 域名 + HTTPS 反代，跨网络与对方通话，见第三节 |
| 移动端优化 | 屏幕常亮（Wake Lock）、按下振动反馈、防误触、刘海屏适配 |
| 断线自愈 | 网络抖动后自动重连并回到原频道 |
| 服务端防护 | 口令校验、帧长/频率限流、发言权超时自动释放、心跳检测死连接 |

---

## 二、目录结构

```
fnos-walkie/
├── server/                 服务端（Node.js，唯一依赖 ws）
│   ├── index.js            入口：HTTP/HTTPS + WebSocket 挂载、优雅关闭
│   ├── config.js           环境变量配置
│   ├── http-app.js         静态资源 + REST 接口 + 安全响应头 + 同源校验
│   ├── rooms.js            频道仓库（口令哈希、管理密钥、持久化）
│   ├── hub.js              连接管理、发言权仲裁、音频帧广播、登录鉴权与节流
│   ├── crypto.js           scrypt 加盐哈希、常量时间比较、并发哈希闸门
│   ├── policy.js           口令强度策略与弱口令黑名单
│   ├── throttle.js         口令失败计数、指数退避与封禁
│   └── util.js             短 ID / 文本清理 / 日志
├── public/                 前端（原生 HTML/CSS/JS，无需构建）
│   ├── index.html          页面结构
│   ├── style.css           深色移动端界面
│   ├── app.js              主逻辑：连接、PTT、成员、消息
│   ├── audio-capture.js    麦克风采集封装
│   ├── audio-player.js     抖动缓冲播放
│   ├── pcm-worklet.js      AudioWorklet：重采样 + 打包 PCM 帧
│   ├── manifest.webmanifest / sw.js / icons/
│   ├── manifest.json       HBuilderX 5+ App 打包配置（public/ 直接可打包）
├── deploy/
│   ├── gen-cert.sh         生成局域网 HTTPS 证书（CA + 服务器证书）
│   ├── Caddyfile           公网反向代理示例（Caddy，自动 HTTPS）
│   └── nginx.conf          公网反向代理示例（Nginx，含 WS Upgrade）
├── android/                Android 原生 App（系统级悬浮窗），独立 Gradle 工程
│   └── app/src/main/java/com/fnos/walkie/
│       ├── MainActivity.kt   配置页与权限申请
│       ├── OverlayService.kt 悬浮球前台服务（核心）
│       ├── WalkieClient.kt   WebSocket + 协议
│       ├── AudioEngine.kt    AudioRecord/AudioTrack 采集播放
│       └── Prefs.kt          本机配置
├── test/smoke.js           端到端冒烟测试（真实起服务 + 双客户端）
├── Dockerfile
├── docker-compose.yml
└── README.md
```

---

## 三、部署到飞牛OS

### 前置：为什么必须用 HTTPS

浏览器规定：**只有在安全上下文（`https://` 或 `http://localhost`）里才允许调用麦克风**。
NAS 是 `http://192.168.x.x:28088` 这种形式，属于非安全上下文，页面能打开但按 PTT 会报「无法使用麦克风」。
所以正式使用前必须先配好证书（见第四节，3 分钟）。

### 方式一：Docker Compose（推荐）

1. 把整个项目目录上传到 NAS，例如 `/vol1/1000/docker/fnos-walkie`（飞牛OS 文件管理器 → 复制粘贴即可）。
2. 生成证书（可选但强烈建议）：

   ```bash
   cd /vol1/1000/docker/fnos-walkie
   bash deploy/gen-cert.sh          # 会在 ./certs 下生成 ca.crt / server.crt / server.key
   ```

3. 启动容器：

   ```bash
   docker compose up -d --build
   docker compose logs -f           # 看到「对讲机服务端 v1.0.0 已启动」即成功
   ```

   也可以在 **飞牛OS → Docker → Compose → 新增项目**，把 `docker-compose.yml` 内容粘进去，保存并启动。

4. 浏览器访问 `https://<NAS地址>:28088`（未配证书则是 `http://<NAS地址>:28088`）。

### 方式二：直接跑 Node（不装 Docker）

最省事的是直接用脚本（自动下载 Node 二进制并装依赖，不碰 Docker Hub）：

```bash
cd /vol1/1000/docker/fnos-walkie
bash deploy/run-node.sh
```

> 如果启动时报 `Error: Cannot find module 'ws'`，说明依赖没装完整（常见于上次安装中断，
> 留下了一个空的 `node_modules/ws` 目录，把检查骗过去了）。执行
> `rm -rf node_modules && bash deploy/run-node.sh` 重跑即可；1.4.2 起脚本改用
> `node_modules/ws/package.json` 判断并在安装前清理残留，不会再出现这个问题。

已经有 Node 的话也可以手动来：

```bash
cd /vol1/1000/docker/fnos-walkie
npm install --omit=dev --registry=https://registry.npmmirror.com
PORT=28088 node server/index.js
```

长期运行建议用 systemd 或 `pm2 start server/index.js --name fnos-walkie`。

### 构建失败：拉不到 node:20-alpine

如果 `docker compose up -d --build` 报：

```
failed to resolve source metadata for docker.io/library/node:20-alpine:
unexpected status from HEAD request to https://docker.fnnas.com/v2/...: 401 Unauthorized
```

**这不是项目代码的问题**，而是 NAS 上配置的 Docker 镜像加速器拉不到这个基础镜像。三条路，任选一条：

**1）换镜像源（最快）**

飞牛OS：Docker → 设置 → 镜像加速，换成可用的地址，或先删掉只留官方源。命令行方式改 `/etc/docker/daemon.json`：

```json
{
  "registry-mirrors": ["https://docker.m.daocloud.io", "https://docker.1panel.live"]
}
```

然后 `systemctl restart docker`。

**2）构建时指定可达的基础镜像**

```bash
docker compose build --build-arg BASE_IMAGE=docker.m.daocloud.io/library/node:20-alpine
docker compose up -d
```

`Dockerfile` 已把基础镜像和 npm 源做成构建参数，换地址不用改文件。

**3）完全不依赖 Docker（最稳）**

```bash
bash deploy/run-node.sh
```

脚本会自动下载 Node 二进制（走 npmmirror）、装依赖并启动，全程不碰 Docker Hub。想常驻可以配 systemd：

```ini
[Unit]
Description=fnos-walkie
After=network.target

[Service]
WorkingDirectory=/vol1/1000/docker/fnos-walkie
ExecStart=/vol1/1000/docker/fnos-walkie/runtime/node/bin/node server/index.js
Environment=PORT=28088
Restart=always

[Install]
WantedBy=multi-user.target
```

### 公网访问（有公网 IP 时）

你的飞牛有公网 IP，那就按下面这条链路走，**只暴露 443 一个端口**：

```
手机(4G/5G) ──TLS──> 路由器 443 ──> NAS 反代(Caddy/Nginx) ──> walkie 容器 28088
```

1. **端口映射**：路由器把外网 `443` 转发到 NAS 的 `443`（若反代装在 NAS 上）。不要直接把 28088 暴露到公网。
2. **域名**：建议绑一个域名（A 记录指公网 IP）。IP 会变的话用 DDNS（阿里云/DNSPod 都有现成脚本）。
3. **证书**：Let's Encrypt 不给纯 IP 签证书，所以有域名是前提。
   - Caddy：`caddy run --config deploy/Caddyfile`，证书全自动申请续期，最省事；
   - Nginx：`certbot --nginx -d walkie.example.com`，再用 `deploy/nginx.conf`。
4. **反代必须透传 WebSocket**：Nginx 的三行 `Upgrade/Connection/Host` 一个都不能少，否则页面能开、语音连不上。示例配置里已写好。
5. **服务端配套设置**（`docker-compose.yml` 的 `environment` 加）：

   | 变量 | 值 | 原因 |
   | --- | --- | --- |
   | `TRUST_PROXY` | `1` | 让服务端从 `X-Forwarded-For` 取真实 IP，否则限流全算在反代头上 |
   | `REQUIRE_PIN` | `1` | 公网上必须强制频道口令 |
   | `ADMIN_PIN` | 自定义 | 防止任何人都能建房 |

6. **公网安全清单**：只用 443 + 强口令 + 保留第 3 节的反代；路由器上只放行这一个端口；NAS 系统与应用保持更新；发现异常登录看容器日志 `[auth fail]`。

**带宽**：一个人说话是 32 KB/s（256 kbps），N 个人收听就是 N×32 KB/s 下行。家庭宽带 100 Mbps 上行通常只有 20~30 Mbps，够 5~8 人同时收听；人再多就把 `SAMPLE_RATE` 降到 8000。

### 端口与防火墙

- 默认端口 `28088`，改 compose 里 `ports: "9000:28088"` 的左边即可。
- 路由器/防火墙需要放行该端口（仅局域网使用则无需映射公网）。
- 想从外网用，建议走 **Cloudflare Tunnel / Tailscale / 自建 frp**，不要直接把 NAS 端口暴露到公网。

---

## 四、HTTPS 证书（三选一）

### 方案 A：自建 CA（脚本已备好，最省事）

```bash
bash deploy/gen-cert.sh
# 指定 IP/域名： IPS="192.168.1.10" DNS="nas.example.com" bash deploy/gen-cert.sh
```

生成的 `certs/ca.crt` 装到手机上并设为受信任即可：

- **iOS**：把 ca.crt 发到手机 → 设置 → 已下载描述文件 → 安装 → 通用 → 关于本机 → 证书信任设置 → 打开该根证书
- **Android**：设置 → 安全 → 加密与凭据 → 安装证书 → **CA 证书** → 选择 ca.crt

> 只点「继续访问」而不装 CA 的话，iOS Safari 仍会拒绝麦克风；Android Chrome 通常可用但不稳定。

### 方案 B：域名 + 免费证书（最正规）

有域名就把它解析到 NAS 内网 IP，用 fnOS 自带的**反向代理**（或 Nginx Proxy Manager）套一层 Let's Encrypt 证书，前端 443 → 后端 28088，用 `https://nas.你的域名` 访问，手机零配置。

### 方案 C：fnOS 应用商店的证书功能

飞牛OS 系统设置里可上传证书，把 `server.crt`/`server.key` 上传后，用系统域名访问并反代到 28088 端口。

---

## 五、手机端「安装」

本项目是 PWA，安装即「添加到主屏幕」，无需应用商店、无需签名：

**Android（Chrome / Edge / 国产浏览器）**
打开站点 → 右上角菜单 → **添加到主屏幕** / 安装应用 → 桌面上出现「对讲机」图标。

**iOS（Safari，必须用 Safari）**
打开站点 → 底部**分享**按钮 → **添加到主屏幕** → 添加。

安装后从桌面图标启动是全屏无地址栏的，和原生 App 观感一致。

### Android 原生 App（系统级悬浮窗）

> **先说明一个系统限制**：浏览器页面做不出真正的系统悬浮窗——切到微信、桌面就没了。
> 想让悬浮球一直浮在任何应用之上，只能走 Android 原生 `SYSTEM_ALERT_WINDOW`。
> **iOS 不开放这个能力**，iPhone 上只能用上面的 PWA。

`android/` 是一个独立的 Kotlin 工程，实现：

- **系统级悬浮球**：在任何界面之上，按住说话、松手收听，拖动可换位置；
- 前台服务常驻（通知栏可一键停止），锁屏/切后台不掉线；
- 复用同一套服务端协议，**可以和浏览器用户进同一个频道互通**；
- 音频参数完全一致：16 kHz / 单声道 / 16 bit / 80ms 一帧。

**构建方式**（本机只有 JDK 1.8、没有 Android SDK，源码未在本地编译验证，需你在 Android Studio 里构建）：

```
Android Studio → Open → 选择 android/ 目录 → 等待 Gradle 同步 → Run ▶
或命令行（需 JDK 17 + Android SDK 34）：
  cd android && ./gradlew assembleDebug
```

首次运行按提示授予三项权限：**录音 → 通知 → 显示在其他应用上层**。然后在配置页填：

- 服务器：`walkie.example.com`（会自动补成 `wss://walkie.example.com/ws`）或完整 `wss://.../ws`
- 频道 ID：`main` 或你创建的频道 ID
- 昵称、口令

**国产 ROM 注意**：小米/华为/OPPO 等要在系统设置里允许该应用「自启动」并把电池策略设为「不限制」，否则息屏后前台服务会被清理。

**自签名证书**怎么让 App 信任：把 `certs/ca.crt` 装进手机（设置 → 安全 → 安装 CA 证书），App 的 `network_security_config.xml` 已允许 user 证书。用域名 + Let's Encrypt 则无需这一步。

> 也可以保留 PWA 方案：频道页右下角有一个可拖拽的**页面内浮动球**，适合临时用；但它只在页面内浮动，切出浏览器就看不见了。

### 不配 HTTPS 也能对讲（App 内可用）

这一点最容易误解，先说结论：

| 使用方式 | 能否不配 HTTPS | 原因 |
| --- | --- | --- |
| 手机浏览器 / PWA | ❌ 不行 | 浏览器规范强制安全上下文，`http://` 下 `navigator.mediaDevices` 直接不存在 |
| Android App（原生或 HBuilderX 壳） | ✅ 可以 | App 不是浏览器页面，不受这条限制，`ws://` 明文可直连 |

也就是说：**只要用 App，服务端完全不配证书也能对讲**。服务端默认就是 HTTP，直接 `docker compose up -d` 即可，什么都不用改。

在 App 的「设置 → 服务器地址」里填 `http://<公网IP>:28088` 或 `http://192.168.1.10:28088`，保存后自动重连。留空则使用当前页面地址（浏览器默认行为）。

> ⚠️ **安全提醒**：`ws://` 是明文传输，语音和口令在公网上可被中间人抓包。只有两种情况可以接受：
> ① 只在局域网内用；② 先走 VPN/组网（Tailscale、ZeroTier）再用内网 IP 访问。
> 要公网直连，还是建议按第四节配 HTTPS，或者至少保证频道口令不是你在别处用过的密码。

### 用 HBuilderX 打包 APK

> **它不是 uni-app 项目，也不该被识别成 uni 项目。**
> HBuilderX 只按项目根目录里有没有 `manifest.json` / `pages.json` 判断类型：uni-app 必须有 `pages.json` + Vue 入口（`main.js`/`App.vue`），且 `manifest.json` 的 `appid` 形如 `__UNI__XXXXXX`；本项目前端是原生 HTML/JS，对应的是 **5+ App（HTML5+）** 类型，项目图标是个「App」，不是 uni 的「u」——打 APK 的能力完全一样，不需要 Vue。
>
> **要打开的是 `public/` 子目录，不是仓库根目录 `fnos-walkie/`。** 根目录只有 `package.json`（Node 服务端），没有 `manifest.json`，HBuilderX 只能当普通文件夹。

`public/` 目录本身就是一个可打包的 **5+ App（HTML5+）** 工程——根目录的 `manifest.json` 就是 HBuilderX 配置，不用再复制第二份前端：

1. HBuilderX → 文件 → 打开目录 → 选择 **`public/`**
2. 右键 `manifest.json` → **应用信息** → 点「重新获取 AppID」（登录 DCloud 账号）。`manifest.json` 里的 `id` 目前是空串，没有 AppID 云打包会被拒绝
3. 检查「App 权限配置」里已勾选：**录音、网络、唤醒锁**（manifest 里已预置）
4. 菜单 **发行 → 原生 App-云打包** → 选 Android → 使用公用证书 → 打包
   > 应用图标已配好（`manifest.json` → `plus.distribute.icons`，指向 `icons/set/icon-48/72/96/144/192.png`），云打包不会再报「缺少应用图标」。
5. 下载 APK 安装到手机

**报错「请求的页面 (file:///storage/emulated/0/Android/data/plus.H5XXXX/apps/H5XXXX/www/index.html) 无法打开」**

意思是 App 里没有找到入口页面 `www/index.html`，只有两种成因：

1. **HBuilderX 打开的不是 `public/`**。左侧项目树里 `index.html` 和 `manifest.json` 必须位于**第一层**；如果它们在一个叫 `public` 的文件夹里，说明项目根选到了仓库根目录，运行时去 `www/index.html` 自然找不到（真实文件在 `www/public/index.html`）。解决：关闭项目 → 文件 → 打开目录 → 选 `public`。
2. **真机运行的资源没同步进手机**。真机运行（标准基座）会把 www 资源推到 `/sdcard/Android/data/plus.<appid>/apps/<appid>/www/`，Android 11+ 与部分国产 ROM 限制该目录写入，推完是空的，于是打不开。解决：**改用云打包**（发行 → 原生 App-云打包），资源打进 APK 内部，不依赖外部存储；或给 HBuilderX 基座开存储权限、数据线改成「传输文件 MTP」模式。

> 报错路径里的 `H5XXXX` 就是你的 AppID，说明项目类型（5+App）识别是正确的，问题只在「入口文件没到位」。

装好后第一次打开会直接弹出「设置」，填服务器地址保存即可。**建议先点一次「环境自检」**，它会把能不能用的前提逐条列出来：

```
安全上下文   : 是 ✓
录音接口     : 可用 ✓
AudioWorklet : 支持 ✓
页面协议     : file:
服务器地址   : http://192.168.1.10:28088
WebSocket    : 连接成功 ✓
```

哪一项是 ✗ 就说明卡在哪，不用瞎猜。

> 为了能在 `file://` 下跑，前端做了两处适配：脚本从 ES module 改为普通脚本（`type="module"` 在 file 协议下会被 CORS 拦），AudioWorklet 从外部文件改为内联 Blob。这两处改动在浏览器里同样工作，行为不变。

### iOS 端

iOS 上有三条路，**只有原生工程能做到"切到别的 App 还有声音"**。

**路径 A：原生 App（推荐，可后台通话）**

`ios/` 是一套完整的 SwiftUI 工程，走 `ws://` 明文，**不需要 HTTPS 证书**：

```bash
cd ios
xcodegen generate        # 或按 ios/README.md 用 Xcode 手动建工程
open FnOSWalkie.xcodeproj
```

Xcode 连 iPhone → Run（免费 Apple ID 即可，7 天需重装）→ 填 `http://NAS_IP:28088` + 频道 + 昵称 → 按住说话。

后台仍能通话靠两件事：`Info.plist` 的 `UIBackgroundModes = audio`，以及 `AVAudioSession` 的 `.playAndRecord + .voiceChat` 会话。
**被用户手动划掉进程后不会再响**（按需求不做 PushKit / CallKit 唤醒）。

**路径 B / C：网页版**

下面两条是网页方案，切到其它 App 会没声，仅作备用。

iOS 网页版存在两条**系统级限制**，先说清楚，不然会白折腾：

1. **WKWebView 把 `file://` 当作非安全上下文**（Android 不是）。所以 HBuilderX 打包的 iOS App 如果跑本地页面，`navigator.mediaDevices` 直接不存在，按住说话一定失败。
2. **安装自制 App 必须有 Apple 开发者账号**（$99/年）签名。HBuilderX 云打包要上传 p12 证书与 mobileprovision，产物是 .ipa，还需经 TestFlight / 爱思助手等方式安装。

因此 iOS 上走这两条路径：

**路径 B：Safari + 添加到主屏幕（零成本，但切到后台就没声）**

1. 服务端配好 HTTPS（第四节，自签或域名都行）
2. iPhone 用 **Safari** 打开 `https://<地址>:28088`
3. 分享 → 添加到主屏幕

iOS 14.3+ 的 Safari 支持 getUserMedia，加主屏幕后全屏无地址栏，观感和 App 基本一致。

**路径 C：HBuilderX 打包 iOS 壳（不推荐）**

`public/manifest.json` 已含 iOS 配置（Bundle ID、麦克风用途描述，证书字段留空待填）。
因为 file:// 不能录音，App 启动后会由 `ios-boot.js` 引导你填 **HTTPS 地址**并跳转过去——壳只负责启动，页面从服务器加载，此时是 https，麦克风正常。

打包步骤：

1. HBuilderX → 打开 `public/` → manifest.json → App 图标 → iOS 设置
2. 填 Bundle ID，上传 p12 与 mobileprovision
3. 发行 → 原生 App-云打包 → iOS → 使用自有证书
4. 用 TestFlight / 爱思助手 / Apple Configurator 安装 .ipa

> 只是想有个图标、不需要后台通话：走路径 B，不必为装个图标购买开发者账号。需要后台通话则必须走路径 A。

**网页版 iOS 的已知限制**（系统限制而非程序缺陷，原生 App 路径 A 已解决前两条）：

- **没有系统级悬浮窗**，切到其它 App 就收不到语音（原生 App 可后台）；
- **不支持 Wake Lock**，屏幕会自动熄灭（Android 可以常亮）；
- **WebView 的 `file://` 非安全上下文**，本地页面无法录音，必须走 HTTPS。

---

## 六、使用说明

1. 打开页面 → 填昵称 → 点频道卡片进入（有口令的会弹窗）；
2. 进入后 **按住底部大圆钮说话**，松开结束；
3. 别人说话时，顶部会显示「XX 正在讲话…」，成员列表同步高亮；
4. 频道被占用时按下去会提示「频道正忙」，等对方说完再按；
5. 切到「消息」页可发文字；点右上角 ⚙ 可调音量 / 振动 / 屏幕常亮。

操作小贴士：
- 桌面浏览器可用**空格键**代替按住按钮，方便调试；
- 建议戴耳机或让手机远离 NAS 音箱，避免回授啸叫（已开回声消除，但物理隔音最有效）；
- 页面切到后台会自动停止发送，防止麦克风一直占用。

---

## 七、本地开发与测试

```bash
npm install
npm start          # http://localhost:28088 —— localhost 属于安全上下文，可直接用麦克风
npm test           # 端到端冒烟测试：起服务 + 双客户端跑完 join/ptt/转发/消息
```

`npm test` 覆盖 30 项：HTTP 接口、静态资源、防目录穿越、加入频道、成员广播、
发言权申请/互斥/释放、语音帧转发一致性、无权限帧丢弃、文字消息、口令校验、
掉线释放发言权，以及安全项——弱口令/短口令拒绝、跨站写请求拒绝、跨站 WebSocket
拒绝、管理密钥鉴权、改密后旧口令失效、旧版 SHA256 记录自动升级为 scrypt、
口令不以明文落盘、连续错误口令触发断开与封禁、单 IP 连接数超限拒绝。

Android 工程另有静态自检（本机无 Android SDK，用它替代一次编译级校验）：

```bash
python tools/android-check.py
# 校验所有 XML 合法性、资源引用（@drawable/@string/@color 与 R.xxx 双向）
# 以及 Manifest 声明的组件是否都有对应源码
```

---

## 八、安全设计

频道口令不是「填个数字意思一下」，这套实现按真实安全需求做了加固：

| 环节 | 做法 | 防的是什么 |
| --- | --- | --- |
| 口令策略 | 6~32 位，可用字母/数字/\`. _ -\`；拦截弱口令黑名单、重复字符、连续序列 | 123456、888888 这类几秒就能试出来的口令 |
| 存储 | scrypt 加盐慢哈希（N=16384, r=8, p=1），每房独立随机盐 | 配置文件被拷走后离线爆破 |
| 比较 | \`timingSafeEqual\` 常量时间比较 | 通过响应时间逐字节猜哈希 |
| 传输 | 口令只走 WSS；日志与接口响应中永不回显 | 明文泄露 |
| 爆破防护 | 按来源 IP 计错：第 3 次起指数退避（0.5s→8s），第 8 次封禁 15 分钟；单连接错 5 次直接断开 | 在线暴力破解 |
| 枚举防护 | 「频道不存在」与「口令错误」共用同一提示，且同样消耗一次慢哈希 | 探测哪些频道存在 |
| 跨站防护 | WS 握手与所有写接口校验 Origin，必须与 Host 同源；仅额外放行 5+App 的 `file://` / `null` 来源（`ALLOW_FILE_ORIGIN=0` 可关闭） | 恶意网页借访客浏览器连内网偷听 |
| 浏览器侧 | CSP、X-Frame-Options DENY、HSTS、Permissions-Policy | XSS、点击劫持、协议降级 |
| 房间归属 | 创建时下发一次性「管理密钥」（服务端只存 SHA256），凭它改口令/删房间 | 他人篡改或删除你的频道 |
| 资源保护 | 全局并发哈希闸门（最多 4 个 scrypt 并行）、建房限流 5 次/分钟 | 并发洪水打满 CPU |
| 审计 | 记录成功/失败登录、建房、改密、删除（含 IP 与频道，不含口令） | 事后追溯 |

`data/rooms.json` 中只有 `{ algo, salt, hash, N, r, p }`，文件权限 600。

**关于旧数据**：1.0.0 用的是裸 SHA256（`sha256('fnos-walkie::' + pin)`）。升级后老记录仍可登录，首次成功登录时自动用你输入的口令重算 scrypt 并覆盖旧哈希，无需手动迁移。

**环境变量**

| 变量 | 默认 | 作用 |
| --- | --- | --- |
| `ADMIN_PIN` | 空 | 设置后，创建频道需提供管理员口令 |
| `REQUIRE_PIN` | 空 | 设为 `1` 时，所有新建频道必须带口令 |
| `TRUST_PROXY` | 空 | 设为 `1` 时采信 `X-Forwarded-For`（反代后部署必开，否则限流会全算到反代 IP 上） |

**忘记口令怎么办**：用创建该频道时下发的「管理密钥」（存在创建者浏览器的 localStorage 里）在房间卡片的「管理」中重设；密钥也丢了就删掉频道重建。系统不提供「找回口令」——能找回就等于能被绕过。

## 九、通信协议（二次开发参考）

WebSocket 端点：`/ws`。

**控制消息（文本帧 JSON）**

| 方向 | 消息 | 说明 |
| --- | --- | --- |
| C→S | `{t:"join", room, name, pin}` | 加入频道 |
| C→S | `{t:"leave"}` | 离开频道 |
| C→S | `{t:"ptt_start"}` / `{t:"ptt_stop"}` | 申请 / 释放发言权 |
| C→S | `{t:"msg", text}` | 文字消息 |
| C→S | `{t:"ping"}` | 应用层心跳 |
| S→C | `{t:"hello", sampleRate, frameSize, version}` | 连接建立 |
| S→C | `{t:"joined", room, you, members, talker}` | 加入成功 |
| S→C | `{t:"peers", members}` | 成员变更 |
| S→C | `{t:"talker", id, name}` / `{t:"talker_end", id}` | 说话者变更 |
| S→C | `{t:"ptt_granted"}` / `{t:"ptt_denied", reason, by}` | 发言权结果 |
| S→C | `{t:"msg", from, text, ts}` / `{t:"sys", text}` | 消息 / 系统提示 |

**音频帧（二进制）**

```
偏移  长度  含义
0     1     帧类型，0x01 = PCM
1     1     保留
2     2     序号（uint16 LE，用于诊断丢帧）
4     N     PCM 采样，int16 LE，单声道 16 kHz
```

**REST**

- `GET /api/health` —— 健康检查
- `GET /api/rooms` —— 频道列表
- `POST /api/rooms` `{name, pin}` —— 创建频道

---

## 十、带宽与容量

单路上行：`16000 × 2 字节 = 32 KB/s`（约 256 kbps）。
一个频道里 1 人说话、N 人在听，服务端下行总量 = `N × 32 KB/s`。
局域网千兆完全无压力；4G 外网访问时建议控制在 5 人以内，或把 `SAMPLE_RATE` 降到 8000。

服务端资源占用极低（单进程、无转码、纯转发），J4125/N100 级别的 NAS 可轻松支撑几十路并发。

---

## 十一、常见问题

**Q：按 PTT 提示「无法使用麦克风」？**
A：99% 是非 HTTPS。确认地址栏是 `https://` 且证书已被信任；iOS 必须装 CA 证书。

**Q：能连上但听不到声音？**
A：① 手机是否静音/媒体音量为 0；② 设置页把「播放音量」拉满；③ 蓝牙耳机有时会抢占音频路由，断开重试。

**Q：延迟有点高？**
A：局域网内正常 150~300 ms。Wi-Fi 信号弱会明显恶化；把 NAS 和手机接同一个 5G 频段 AP。

**Q：能支持多人同时说话吗？**
A：当前是标准对讲机语义（半双工、先到先得）。要全双工会议效果，需要改成 WebRTC + 服务端混音，属于另一个量级的改造。

**Q：重启容器后频道丢了？**
A：频道配置持久化在 `data/rooms.json`，确认 compose 里 `./data:/data` 挂载正常。

**Q：忘了频道口令 / 想改口令？**
A：在创建该频道的那台手机的频道卡片上点「管理」，输入新口令即可（管理密钥自动带出）。若是在别的设备，需要粘贴创建时下发的管理密钥。密钥彻底丢失就只能删除重建。

**Q：提示「尝试次数过多」？**
A：同一 IP 连续输错 8 次会封禁 15 分钟（防爆破）。等一会儿，或重启容器清空计数。

---

## 十二、可以继续扩展的方向

- **录音存档**：服务端把某频道音频帧直接落成 `.pcm`/`.wav` 存到 NAS 共享目录，做「通话留痕」；
- **WebRTC 全双工**：用 mediasoup/ion-sfu 做 SFU，支持多人同时说话；
- **APK 打包**：Capacitor 套壳，配一个「服务器地址」设置项；
- **多频道混排**：一个客户端同时监听两个频道（例如「全台广播」+「本组通话」）；
- **鉴权升级**：把口令换成账号体系（JWT），甚至对接 fnOS 的用户体系。

---

## 十三、许可

仅作自用/学习项目，可自由修改分发。使用前请遵守当地无线电与隐私相关法规，录音场景需取得对方同意。
