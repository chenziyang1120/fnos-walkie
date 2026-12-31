import Foundation

/// 服务端下发的成员信息
struct Peer: Identifiable, Equatable {
    let id: String
    let name: String
}

/// 聊天/系统消息
struct ChatLine: Identifiable, Equatable {
    enum Kind { case mine, other, system, join, leave }
    let id = UUID()
    let kind: Kind
    let who: String
    let text: String
}

/// 与服务端 server/hub.js 对齐的 WebSocket 客户端
/// 文本协议：{t:"join"} {t:"leave"} {t:"ptt_start"} {t:"ptt_stop"} {t:"msg"} {t:"ping"}
/// 二进制帧：[0]=0x01  [1]=0  [2..3]=seq(u16LE)  [4..]=int16LE PCM / 单声道 / 16kHz
final class WalkieClient: NSObject {

    // 回调（主线程）
    var onJoined: ((Peer, [Peer]) -> Void)?
    var onPeers: (([Peer]) -> Void)?
    var onTalker: ((Peer?) -> Void)?
    var onSys: ((ChatLine) -> Void)?
    var onText: ((Peer, String) -> Void)?
    var onAudio: ((Data) -> Void)?
    var onError: ((String) -> Void)?
    /// 进入成功后回传服务端确认的房间 id 与名称（用真实 id 记录最近频道，避免按名字兜底时记错）
    var onRoom: ((String, String) -> Void)?
    var onClosed: ((String) -> Void)?

    private var task: URLSessionWebSocketTask?
    private var session: URLSession!
    private var seq: UInt16 = 0
    private var closedByUs = false

    override init() {
        super.init()
        let cfg = URLSessionConfiguration.default
        cfg.timeoutIntervalForRequest = 15
        cfg.waitsForConnectivity = false
        session = URLSession(configuration: cfg)
    }

    /// 由 http(s)://host:port 推导 ws(s)://host:port/ws
    static func wsURL(from server: String) -> URL? {
        var s = server.trimmingCharacters(in: .whitespacesAndNewlines)
        if s.isEmpty { return nil }
        if !s.contains("://") { s = "http://" + s }
        guard var comp = URLComponents(string: s), let host = comp.host else { return nil }
        let port = comp.port ?? (comp.scheme == "https" ? 443 : 80)
        comp.scheme = (comp.scheme == "https") ? "wss" : "ws"
        comp.path = "/ws"
        comp.query = nil
        comp.fragment = nil
        comp.host = host
        comp.port = port
        return comp.url
    }

    func connect(server: String) -> Bool {
        guard let url = WalkieClient.wsURL(from: server) else {
            onError?("服务器地址格式不正确")
            return false
        }
        closedByUs = false
        let t = session.webSocketTask(with: url)
        task = t
        t.resume()
        receive()
        return true
    }

    func join(name: String, room: String, pin: String) {
        send(["t": "join", "name": name, "room": room, "pin": pin])
    }

    func leave() {
        send(["t": "leave"])
    }

    func startTalk() { send(["t": "ptt_start"]) }
    func stopTalk() { send(["t": "ptt_stop"]) }
    func sendText(_ text: String) { send(["t": "msg", "text": text]) }

    func send(_ dict: [String: Any]) {
        guard let task = task,
              let data = try? JSONSerialization.data(withJSONObject: dict),
              let str = String(data: data, encoding: .utf8) else { return }
        task.send(.string(str)) { _ in }
    }

    /// 发送一帧 PCM（已按 1280 样本切好）
    func sendAudio(_ pcm: Data) {
        guard let task = task else { return }
        var frame = Data(capacity: pcm.count + 4)
        frame.append(0x01)
        frame.append(0x00)
        let s = seq
        seq = seq &+ 1
        frame.append(UInt8(s & 0xff))
        frame.append(UInt8(s >> 8))
        frame.append(pcm)
        task.send(.data(frame)) { _ in }
    }

    func close() {
        closedByUs = true
        task?.cancel(with: .normalClosure, reason: nil)
        task = nil
    }

    private func receive() {
        task?.receive { [weak self] result in
            guard let self = self else { return }
            switch result {
            case .failure(let err):
                DispatchQueue.main.async {
                    if !self.closedByUs {
                        self.onClosed?(Self.describe(err))
                    }
                }
            case .success(let message):
                switch message {
                case .string(let text):
                    self.handleControl(text)
                case .data(let data):
                    DispatchQueue.main.async { self.onAudio?(data) }
                @unknown default:
                    break
                }
                self.receive()
            }
        }
    }

    private func handleControl(_ raw: String) {
        guard let data = raw.data(using: .utf8),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let t = obj["t"] as? String else { return }

        DispatchQueue.main.async {
            switch t {
            case "joined":
                if let rd = obj["room"] as? [String: Any],
                   let rid = rd["id"] as? String, !rid.isEmpty {
                    self.onRoom?(rid, rd["name"] as? String ?? rid)
                }
                let youDict = obj["you"] as? [String: Any] ?? [:]
                let me = Peer(id: youDict["id"] as? String ?? "",
                              name: youDict["name"] as? String ?? "")
                self.onJoined?(me, Self.parsePeers(obj["members"]))
            case "peers":
                self.onPeers?(Self.parsePeers(obj["members"]))
            case "talker":
                let id = obj["id"] as? String ?? ""
                let name = obj["name"] as? String ?? ""
                self.onTalker?(Peer(id: id, name: name))
            case "talker_end":
                self.onTalker?(nil)
            case "sys":
                let text = obj["text"] as? String ?? ""
                let kind = obj["kind"] as? String ?? ""
                let name = obj["name"] as? String ?? ""
                let k: ChatLine.Kind = (kind == "leave") ? .leave : (kind == "join" ? .join : .system)
                self.onSys?(ChatLine(kind: k, who: name, text: text))
            case "msg":
                let from = obj["from"] as? [String: Any] ?? [:]
                let peer = Peer(id: from["id"] as? String ?? "",
                                name: from["name"] as? String ?? "对方")
                self.onText?(peer, obj["text"] as? String ?? "")
            case "error":
                self.onError?(obj["msg"] as? String ?? "操作失败")
            default:
                break
            }
        }
    }

    private static func parsePeers(_ any: Any?) -> [Peer] {
        guard let arr = any as? [[String: Any]] else { return [] }
        return arr.compactMap { d in
            guard let id = d["id"] as? String else { return nil }
            return Peer(id: id, name: d["name"] as? String ?? "未知")
        }
    }

    private static func describe(_ err: Error) -> String {
        let ns = err as NSError
        if ns.domain == NSURLErrorDomain {
            switch ns.code {
            case NSURLErrorCannotConnectToHost, NSURLErrorCannotFindHost:
                return "连不上服务器，请检查地址与端口"
            case NSURLErrorTimedOut:
                return "连接超时"
            case NSURLErrorNetworkConnectionLost:
                return "网络已断开"
            case NSURLErrorNotConnectedToInternet:
                return "设备未联网"
            default:
                return "连接中断（\(ns.code)）"
            }
        }
        return "连接中断"
    }
}
