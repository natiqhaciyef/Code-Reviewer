// Code Reviewer — macOS desktop shell.
//  • Dock + menu-bar icon; window hosts the local web app (starts the Node server if needed).
//  • Global hotkey ⌃⌘S from any app: takes the selected text (copies it), or — when nothing is
//    selected — lets you drag a region on screen and reads the code with on-device OCR (Vision).
//    The code is located in your open repositories and explained ("why does this exist?").
import AppKit
import Carbon.HIToolbox
import Vision
import WebKit

let PORT = 4870
let BASE = "http://localhost:\(PORT)"

final class AppDelegate: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate {
  var window: NSWindow!
  var webView: WKWebView!
  var statusItem: NSStatusItem!
  var server: Process?
  var hotKeyRef: EventHotKeyRef?
  var busy = false

  // ── lifecycle ────────────────────────────────────────────────────────────
  func applicationDidFinishLaunching(_ note: Notification) {
    buildMenu()
    buildStatusItem()
    buildWindow()
    registerHotKey()
    ensureServer { [weak self] ok in
      guard let self else { return }
      if ok { self.webView.load(URLRequest(url: URL(string: BASE)!)) }
      else { self.showError("Could not start the Code Reviewer server.\nCheck that Node.js 18+ is installed.\nHome: \(self.home)") }
    }
    // Ask once for Accessibility so ⌃⌘S can copy the selection in other apps (optional: OCR works without it).
    if !UserDefaults.standard.bool(forKey: "askedAX") {
      UserDefaults.standard.set(true, forKey: "askedAX")
      _ = AXIsProcessTrustedWithOptions([kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary)
    }
  }

  func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows: Bool) -> Bool { showWindow(); return true }
  func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }
  func applicationWillTerminate(_ note: Notification) { server?.terminate() }

  // ── server ───────────────────────────────────────────────────────────────
  var home: String { Bundle.main.object(forInfoDictionaryKey: "CRHome") as? String ?? "" }

  func nodePath() -> String? {
    var c: [String] = []
    if let n = Bundle.main.object(forInfoDictionaryKey: "CRNode") as? String { c.append(n) }
    c += ["/opt/homebrew/bin/node", "/usr/local/bin/node", "\(NSHomeDirectory())/.volta/bin/node", "/usr/bin/node"]
    return c.first { FileManager.default.isExecutableFile(atPath: $0) }
  }

  func health(_ done: @escaping (Bool) -> Void) {
    var req = URLRequest(url: URL(string: "\(BASE)/api/health")!); req.timeoutInterval = 1.5
    URLSession.shared.dataTask(with: req) { data, _, _ in
      let ok = data.flatMap { String(data: $0, encoding: .utf8) }?.contains("code-reviewer") ?? false
      DispatchQueue.main.async { done(ok) }
    }.resume()
  }

  func ensureServer(_ done: @escaping (Bool) -> Void) {
    health { [weak self] ok in
      guard let self else { return }
      if ok { return done(true) }
      guard let node = self.nodePath(), !self.home.isEmpty else { return done(false) }
      let p = Process()
      p.executableURL = URL(fileURLWithPath: node)
      p.arguments = ["\(self.home)/bin/code-reviewer.js", "serve", "--no-open", "--port", "\(PORT)"]
      p.currentDirectoryURL = URL(fileURLWithPath: NSHomeDirectory())
      var env = ProcessInfo.processInfo.environment
      env["PATH"] = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:\(env["PATH"] ?? "")"
      env["CR_OPEN_CWD"] = "0"
      p.environment = env
      let log = FileHandle(forWritingAtPath: "/dev/null")
      p.standardOutput = log; p.standardError = log
      do { try p.run() } catch { return done(false) }
      self.server = p
      var tries = 0
      func poll() {
        self.health { ok in
          if ok { return done(true) }
          tries += 1
          if tries > 40 { return done(false) }
          DispatchQueue.main.asyncAfter(deadline: .now() + 0.25, execute: poll)
        }
      }
      poll()
    }
  }

  // ── UI ───────────────────────────────────────────────────────────────────
  func buildWindow() {
    let cfg = WKWebViewConfiguration()
    webView = WKWebView(frame: .zero, configuration: cfg)
    webView.navigationDelegate = self
    webView.uiDelegate = self
    window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1400, height: 880), styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
    window.title = "Code Reviewer"
    window.contentView = webView
    window.isReleasedWhenClosed = false
    window.setFrameAutosaveName("CodeReviewerMain")
    window.center()
    window.makeKeyAndOrderFront(nil)
    webView.loadHTMLString("<body style='font:14px -apple-system;background:#0f1115;color:#8b93a3;display:flex;align-items:center;justify-content:center;height:100vh'>Starting Code Reviewer…</body>", baseURL: nil)
  }

  func showWindow() { NSApp.activate(ignoringOtherApps: true); window.makeKeyAndOrderFront(nil) }

  // Links to other sites open in the default browser; file downloads (exports) go to Downloads.
  func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
    if let url = action.request.url, url.host != nil, url.host != "localhost" { NSWorkspace.shared.open(url); return decisionHandler(.cancel) }
    decisionHandler(action.shouldPerformDownload ? .download : .allow)
  }
  func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
    let a = NSAlert(); a.messageText = message; a.addButton(withTitle: "OK"); a.addButton(withTitle: "Cancel")
    completionHandler(a.runModal() == .alertFirstButtonReturn)
  }

  func buildStatusItem() {
    statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
    if let img = NSImage(named: "AppIcon") ?? NSApp.applicationIconImage?.copy() as? NSImage {
      img.size = NSSize(width: 18, height: 18); statusItem.button?.image = img
    }
    statusItem.button?.toolTip = "Code Reviewer — ⌃⌘S analyzes the selected code"
    let m = NSMenu()
    m.addItem(withTitle: "Open Code Reviewer", action: #selector(openMain), keyEquivalent: "")
    m.addItem(withTitle: "Analyze Selection  ⌃⌘S", action: #selector(hotKeyPressed), keyEquivalent: "")
    m.addItem(withTitle: "Analyze Screen Region…", action: #selector(analyzeRegion), keyEquivalent: "")
    m.addItem(.separator())
    m.addItem(withTitle: "Open in Browser", action: #selector(openBrowser), keyEquivalent: "")
    m.addItem(withTitle: "Accessibility Permission…", action: #selector(openAXSettings), keyEquivalent: "")
    m.addItem(.separator())
    m.addItem(withTitle: "Quit Code Reviewer", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
    m.items.forEach { if $0.action != #selector(NSApplication.terminate(_:)) { $0.target = self } }
    statusItem.menu = m
  }

  func buildMenu() {
    let main = NSMenu()
    let appItem = NSMenuItem(); main.addItem(appItem)
    let appMenu = NSMenu()
    appMenu.addItem(withTitle: "About Code Reviewer", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
    appMenu.addItem(.separator())
    appMenu.addItem(withTitle: "Hide Code Reviewer", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
    appMenu.addItem(withTitle: "Quit Code Reviewer", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
    appItem.submenu = appMenu
    let editItem = NSMenuItem(); main.addItem(editItem)
    let edit = NSMenu(title: "Edit")
    edit.addItem(withTitle: "Undo", action: Selector(("undo:")), keyEquivalent: "z")
    edit.addItem(withTitle: "Redo", action: Selector(("redo:")), keyEquivalent: "Z")
    edit.addItem(.separator())
    edit.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
    edit.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
    edit.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
    edit.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
    editItem.submenu = edit
    let toolsItem = NSMenuItem(); main.addItem(toolsItem)
    let tools = NSMenu(title: "Analyze")
    let a = tools.addItem(withTitle: "Analyze Selection", action: #selector(hotKeyPressed), keyEquivalent: "s"); a.keyEquivalentModifierMask = [.control, .command]; a.target = self
    tools.addItem(withTitle: "Analyze Screen Region…", action: #selector(analyzeRegion), keyEquivalent: "").target = self
    tools.addItem(withTitle: "Reload", action: #selector(reload), keyEquivalent: "r").target = self
    toolsItem.submenu = tools
    NSApp.mainMenu = main
  }

  @objc func openMain() { showWindow() }
  @objc func reload() { webView.reload() }
  @objc func openBrowser() { NSWorkspace.shared.open(URL(string: BASE)!) }
  @objc func openAXSettings() {
    _ = AXIsProcessTrustedWithOptions([kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary)
    NSWorkspace.shared.open(URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility")!)
  }

  func showError(_ text: String) {
    let a = NSAlert(); a.messageText = "Code Reviewer"; a.informativeText = text; a.alertStyle = .warning; a.runModal()
  }

  // ── global hotkey ⌃⌘S ────────────────────────────────────────────────────
  func registerHotKey() {
    var spec = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
    let me = Unmanaged.passUnretained(self).toOpaque()
    InstallEventHandler(GetApplicationEventTarget(), { _, _, user in
      let d = Unmanaged<AppDelegate>.fromOpaque(user!).takeUnretainedValue()
      DispatchQueue.main.async { d.hotKeyPressed() }
      return noErr
    }, 1, &spec, me, nil)
    let id = EventHotKeyID(signature: OSType(0x43525653), id: 1) // 'CRVS'
    let status = RegisterEventHotKey(UInt32(kVK_ANSI_S), UInt32(controlKey | cmdKey), id, GetApplicationEventTarget(), 0, &hotKeyRef)
    if status != noErr { NSLog("Code Reviewer: ⌃⌘S is already used by another app (status \(status))") }
  }

  @objc func hotKeyPressed() {
    if busy { return }
    // In our own window: let the page analyze its own selection.
    if NSApp.isActive, window.isKeyWindow {
      webView.evaluateJavaScript("window.CR && window.CR.hotkey()", completionHandler: nil)
      return
    }
    let front = NSWorkspace.shared.frontmostApplication
    let source = front?.localizedName ?? "another app"
    busy = true
    copySelection(from: front) { [weak self] text in
      guard let self else { return }
      if let text, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
        self.send(text, source: source)
      } else {
        self.captureRegion(source: source)
      }
    }
  }

  @objc func analyzeRegion() {
    if busy { return }
    busy = true
    captureRegion(source: "screen")
  }

  /// Copies the current selection of the frontmost app with a synthetic ⌘C, then restores the clipboard.
  func copySelection(from app: NSRunningApplication?, _ done: @escaping (String?) -> Void) {
    guard AXIsProcessTrusted(), app?.bundleIdentifier != Bundle.main.bundleIdentifier else { return done(nil) }
    let pb = NSPasteboard.general
    let saved = pb.pasteboardItems?.map { item -> NSPasteboardItem in
      let copy = NSPasteboardItem()
      for t in item.types { if let d = item.data(forType: t) { copy.setData(d, forType: t) } }
      return copy
    } ?? []
    let before = pb.changeCount
    // Wait until the hotkey's modifiers are released so the target app sees a clean ⌘C.
    var waited = 0
    func fire() {
      let mods = NSEvent.modifierFlags.intersection([.control, .option, .shift])
      if !mods.isEmpty && waited < 15 { waited += 1; DispatchQueue.main.asyncAfter(deadline: .now() + 0.05, execute: fire); return }
      let src = CGEventSource(stateID: .combinedSessionState)
      for down in [true, false] {
        let e = CGEvent(keyboardEventSource: src, virtualKey: CGKeyCode(kVK_ANSI_C), keyDown: down)
        e?.flags = .maskCommand
        e?.post(tap: .cghidEventTap)
      }
      var checks = 0
      func check() {
        if pb.changeCount != before {
          let text = pb.string(forType: .string)
          pb.clearContents(); if !saved.isEmpty { pb.writeObjects(saved) }
          return done(text)
        }
        checks += 1
        if checks > 8 { return done(nil) }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.05, execute: check)
      }
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.08, execute: check)
    }
    fire()
  }

  /// Interactive region capture (crosshair like ⌘⇧4), then on-device OCR.
  func captureRegion(source: String) {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("cr-capture-\(UUID().uuidString).png")
    let p = Process()
    p.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
    p.arguments = ["-i", "-x", "-o", tmp.path]
    p.terminationHandler = { [weak self] _ in
      DispatchQueue.main.async {
        guard let self else { return }
        guard let img = NSImage(contentsOf: tmp), let cg = img.cgImage(forProposedRect: nil, context: nil, hints: nil) else { self.busy = false; return } // cancelled
        try? FileManager.default.removeItem(at: tmp)
        self.ocr(cg) { text in
          if text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            self.busy = false
            self.showError("No text was found in the selected region.")
          } else {
            self.send(text, source: "\(source) (screen)")
          }
        }
      }
    }
    do { try p.run() } catch { busy = false; showError("Screen capture failed: \(error.localizedDescription)") }
  }

  func ocr(_ image: CGImage, _ done: @escaping (String) -> Void) {
    let req = VNRecognizeTextRequest { req, _ in
      let obs = (req.results as? [VNRecognizedTextObservation]) ?? []
      // Group into lines top-to-bottom; keep rough indentation from the x position.
      let minX = obs.map { $0.boundingBox.minX }.min() ?? 0
      let widths = obs.compactMap { o -> CGFloat? in
        guard let s = o.topCandidates(1).first?.string, !s.isEmpty else { return nil }
        return o.boundingBox.width / CGFloat(s.count)
      }.sorted()
      let charW = widths.isEmpty ? 0.01 : widths[widths.count / 2] // median character width
      let lines = obs.sorted { $0.boundingBox.midY > $1.boundingBox.midY }.compactMap { o -> String? in
        guard let s = o.topCandidates(1).first?.string else { return nil }
        let indent = max(0, Int(((o.boundingBox.minX - minX) / max(charW, 0.001)).rounded()))
        return String(repeating: " ", count: min(indent, 40)) + s
      }
      DispatchQueue.main.async { done(lines.joined(separator: "\n")) }
    }
    req.recognitionLevel = .accurate
    req.usesLanguageCorrection = false
    DispatchQueue.global(qos: .userInitiated).async {
      try? VNImageRequestHandler(cgImage: image, options: [:]).perform([req])
    }
  }

  /// Send the code to the server; it finds the file/lines in your repos and starts the explanation.
  func send(_ text: String, source: String) {
    ensureServer { [weak self] ok in
      guard let self else { return }
      guard ok else { self.busy = false; return self.showError("Code Reviewer server is not running.") }
      var req = URLRequest(url: URL(string: "\(BASE)/api/snippet")!)
      req.httpMethod = "POST"
      req.setValue("application/json", forHTTPHeaderField: "Content-Type")
      req.setValue("1", forHTTPHeaderField: "X-Code-Reviewer")
      req.httpBody = try? JSONSerialization.data(withJSONObject: ["text": text, "source": source])
      URLSession.shared.dataTask(with: req) { data, _, _ in
        let json = data.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] } ?? [:]
        DispatchQueue.main.async {
          self.busy = false
          if let err = json["error"] as? String { self.showWindow(); return self.showError(err) }
          var q = URLComponents(); q.queryItems = [
            URLQueryItem(name: "p", value: json["project"] as? String),
            URLQueryItem(name: "j", value: json["jobId"] as? String),
            URLQueryItem(name: "found", value: (json["found"] as? Bool ?? false) ? "1" : "0"),
            URLQueryItem(name: "f", value: json["file"] as? String),
            URLQueryItem(name: "s", value: (json["start"] as? NSNumber)?.stringValue),
            URLQueryItem(name: "e", value: (json["end"] as? NSNumber)?.stringValue),
          ]
          let hash = "#analyze?\(q.percentEncodedQuery ?? "")"
          self.showWindow()
          if self.webView.url?.absoluteString.hasPrefix(BASE) == true {
            self.webView.evaluateJavaScript("location.hash = \(String(reflecting: hash))", completionHandler: nil)
          } else {
            self.webView.load(URLRequest(url: URL(string: "\(BASE)/\(hash)")!))
          }
        }
      }.resume()
    }
  }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
