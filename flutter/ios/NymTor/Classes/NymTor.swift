import Flutter
import Foundation
import Security

@_silgen_name("arti_start_authenticated")
private func arti_start_authenticated(
  _ dataDir: UnsafePointer<CChar>, _ port: UInt16, _ secret: UnsafePointer<CChar>
) -> Int32
@_silgen_name("arti_stop") private func arti_stop() -> Int32
@_silgen_name("arti_is_running") private func arti_is_running() -> Int32
@_silgen_name("arti_bootstrap_progress") private func arti_bootstrap_progress() -> Int32
@_silgen_name("arti_bound_port") private func arti_bound_port() -> Int32
@_silgen_name("arti_go_dormant") private func arti_go_dormant() -> Int32
@_silgen_name("arti_wake") private func arti_wake() -> Int32

public final class NymTor {
  private static let queue = DispatchQueue(label: "app.nymchat.tor")
  private static let slowStart: TimeInterval = 90
  private static let stopWait: TimeInterval = 12

  private static var secret = ""
  private static var startedAt: Date?

  private static var supported: Bool {
    if #available(iOS 16.0, *) { return true }
    return false
  }

  public static func register(with messenger: FlutterBinaryMessenger) {
    let channel = FlutterMethodChannel(name: "app.nymchat/tor", binaryMessenger: messenger)
    channel.setMethodCallHandler { call, result in
      let method = call.method
      if method == "supported" {
        result(supported)
        return
      }
      guard ["start", "restart", "stop", "wipe", "dormant"].contains(method) else {
        result(FlutterMethodNotImplemented)
        return
      }
      guard supported else {
        result(method == "start" || method == "restart" ? ["state": "unsupported"] : nil)
        return
      }
      let dormant = call.arguments as? Bool ?? false
      queue.async {
        var reply: Any?
        switch method {
        case "start":
          reply = start()
        case "restart":
          halt()
          reply = start()
        case "stop":
          halt()
        case "wipe":
          let again = startedAt != nil
          halt()
          if let dir = directory() { try? FileManager.default.removeItem(at: dir) }
          if again { _ = start() }
        default:
          if startedAt != nil { _ = dormant ? arti_go_dormant() : arti_wake() }
        }
        DispatchQueue.main.async { result(reply) }
      }
    }
  }

  private static func start() -> [String: Any] {
    let running = arti_is_running()
    if running == 1, startedAt != nil { return status() }
    if running == 2 { return ["state": "starting"] }
    guard let dir = directory(), let fresh = newSecret() else { return ["state": "failing"] }
    secret = fresh
    let code = dir.path.withCString { path in
      fresh.withCString { arti_start_authenticated(path, 0, $0) }
    }
    guard code == 0 else {
      startedAt = nil
      return ["state": "failing"]
    }
    startedAt = Date()
    return status()
  }

  private static func status() -> [String: Any] {
    let port = Int(arti_bound_port())
    if port > 0, arti_bootstrap_progress() >= 100 {
      return ["state": "ready", "port": port, "secret": secret]
    }
    let late = startedAt.map { Date().timeIntervalSince($0) > slowStart } ?? false
    return ["state": late ? "failing" : "starting"]
  }

  private static func halt() {
    startedAt = nil
    guard arti_is_running() != 0 else { return }
    _ = arti_stop()
    let limit = Date().addingTimeInterval(stopWait)
    while arti_is_running() != 0, Date() < limit {
      Thread.sleep(forTimeInterval: 0.1)
    }
  }

  private static func newSecret() -> String? {
    var bytes = [UInt8](repeating: 0, count: 32)
    guard SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) == errSecSuccess else { return nil }
    return bytes.map { String(format: "%02x", $0) }.joined()
  }

  private static func directory() -> URL? {
    let files = FileManager.default
    guard
      let base = try? files.url(
        for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
    else { return nil }
    var dir = base.appendingPathComponent("tor", isDirectory: true)
    do {
      try files.createDirectory(
        at: dir, withIntermediateDirectories: true,
        attributes: [
          .protectionKey: FileProtectionType.completeUntilFirstUserAuthentication,
          .posixPermissions: 0o700,
        ])
    } catch {
      return nil
    }
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    try? dir.setResourceValues(values)
    return dir
  }
}
