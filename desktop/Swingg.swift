import AppKit
import CryptoKit
import WebKit
import UniformTypeIdentifiers

@main
struct SwinggApplication {
    static func main() {
        let application = NSApplication.shared
        let delegate = SwinggDelegate()
        application.delegate = delegate
        application.setActivationPolicy(.regular)
        application.run()
        withExtendedLifetime(delegate) {}
    }
}

@MainActor
final class SwinggDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
    private var window: NSWindow!
    private var status: NSTextField!
    private var webView: WKWebView!
    private var server: Process?
    private var startup: Task<Void, Never>?
    private var browsers: [String: PlatformBrowser] = [:]
    private var traceWindows: [NSWindow] = []
    private var lastTraceURL: URL?
    private var lastTraceOpenedAt = Date.distantPast

    private let install = Bundle.main.infoDictionary ?? [:]
    private var workspace: String { install["SwinggWorkspace"] as? String ?? "" }
    private var node: String { install["SwinggNode"] as? String ?? "" }
    private var port: Int { install["SwinggPort"] as? Int ?? 4320 }
    private var origin: URL { URL(string: "http://127.0.0.1:\(port)")! }
    private var logURL: URL { URL(fileURLWithPath: workspace).appendingPathComponent("data/runtime/desktop.log") }

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.regular)
        if let icon = Bundle.main.url(forResource: "Swingg", withExtension: "icns"),
           let image = NSImage(contentsOf: icon) {
            NSApp.applicationIconImage = image
        }
        createMenu()
        createWindow()
        start()
    }

    private func createMenu() {
        let bar = NSMenu()
        let appItem = NSMenuItem()
        let app = NSMenu()
        app.addItem(withTitle: "关于 Swingg", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        app.addItem(withTitle: "重新载入工作台", action: #selector(reload), keyEquivalent: "r").target = self
        app.addItem(withTitle: "显示运行日志", action: #selector(revealLog), keyEquivalent: "").target = self
        app.addItem(withTitle: "Swingg Trace", action: #selector(openTraces), keyEquivalent: "t").target = self
        app.addItem(.separator())
        app.addItem(withTitle: "退出 Swingg", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appItem.submenu = app
        bar.addItem(appItem)

        let editItem = NSMenuItem()
        let edit = NSMenu(title: "编辑")
        edit.addItem(withTitle: "撤销", action: Selector(("undo:")), keyEquivalent: "z")
        edit.addItem(withTitle: "重做", action: Selector(("redo:")), keyEquivalent: "Z")
        edit.addItem(.separator())
        edit.addItem(withTitle: "剪切", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        edit.addItem(withTitle: "拷贝", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        edit.addItem(withTitle: "粘贴", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        edit.addItem(withTitle: "全选", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        editItem.submenu = edit
        bar.addItem(editItem)

        let windowItem = NSMenuItem()
        let windowMenu = NSMenu(title: "窗口")
        windowMenu.addItem(withTitle: "关闭窗口", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        windowMenu.addItem(withTitle: "最小化", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        windowMenu.addItem(withTitle: "缩放", action: #selector(NSWindow.performZoom(_:)), keyEquivalent: "")
        windowItem.submenu = windowMenu
        bar.addItem(windowItem)
        NSApp.windowsMenu = windowMenu
        NSApp.mainMenu = bar
    }

    private func createWindow() {
        let configuration = WKWebViewConfiguration()
        configuration.preferences.javaScriptCanOpenWindowsAutomatically = true
        configuration.userContentController.add(self, name: "openPlatform")
        webView = WKWebView(frame: .zero, configuration: configuration)
        webView.navigationDelegate = self
        webView.uiDelegate = self

        let screen = NSScreen.main?.visibleFrame.size ?? NSSize(width: 1440, height: 900)
        let size = NSSize(width: min(1320, screen.width - 40), height: min(880, screen.height - 40))
        window = NSWindow(contentRect: NSRect(origin: .zero, size: size),
                          styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
                          backing: .buffered, defer: false)
        window.title = "Swingg"
        window.titlebarAppearsTransparent = true
        window.titleVisibility = .hidden
        window.minSize = NSSize(width: 940, height: 580)
        window.isReleasedWhenClosed = false
        window.delegate = self
        window.setFrameAutosaveName("SwinggWorkbench")
        window.center()

        let content = NSView()
        window.contentView = content
        status = NSTextField(wrappingLabelWithString: "正在启动本地工作台…")
        status.alignment = .center
        let titlebar = TitlebarZoomView()
        content.addSubview(webView)
        content.addSubview(status)
        content.addSubview(titlebar)
        webView.translatesAutoresizingMaskIntoConstraints = false
        status.translatesAutoresizingMaskIntoConstraints = false
        titlebar.translatesAutoresizingMaskIntoConstraints = false
        webView.isHidden = true
        NSLayoutConstraint.activate([
            webView.topAnchor.constraint(equalTo: content.topAnchor),
            webView.bottomAnchor.constraint(equalTo: content.bottomAnchor),
            webView.leadingAnchor.constraint(equalTo: content.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: content.trailingAnchor),
            titlebar.topAnchor.constraint(equalTo: content.topAnchor),
            titlebar.leadingAnchor.constraint(equalTo: content.leadingAnchor),
            titlebar.trailingAnchor.constraint(equalTo: content.trailingAnchor),
            titlebar.heightAnchor.constraint(equalToConstant: 28),
            status.centerXAnchor.constraint(equalTo: content.centerXAnchor),
            status.centerYAnchor.constraint(equalTo: content.centerYAnchor),
            status.widthAnchor.constraint(lessThanOrEqualToConstant: 540),
        ])
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    private struct Health: Decodable {
        let service: String
        let workspaceId: String
    }

    private func workbenchIsRunning() async -> Bool {
        let request = URLRequest(url: origin.appendingPathComponent("api/health"),
                                 cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 1)
        guard let (data, response) = try? await URLSession.shared.data(for: request),
              (response as? HTTPURLResponse)?.statusCode == 200,
              let health = try? JSONDecoder().decode(Health.self, from: data) else { return false }
        let workspaceHash = SHA256.hash(data: Data(workspace.utf8)).prefix(8)
            .map { String(format: "%02x", $0) }.joined()
        return health.service == "swingg-web" && health.workspaceId == workspaceHash
    }

    private func start() {
        startup?.cancel()
        showStatus("正在启动本地工作台…")
        startup = Task {
            if await workbenchIsRunning() {
                if !Task.isCancelled { loadWorkbench() }
                return
            }
            guard !Task.isCancelled else { return }
            do {
                if server?.isRunning != true { try startServer() }
                for _ in 0..<80 {
                    try await Task.sleep(for: .milliseconds(250))
                    if await workbenchIsRunning() {
                        if !Task.isCancelled { loadWorkbench() }
                        return
                    }
                    if server?.isRunning != true { break }
                }
                if !Task.isCancelled {
                    showStatus("Swingg 无法启动。请在 Swingg 菜单查看运行日志，或按 ⌘R 重试。")
                }
            } catch is CancellationError {
                return
            } catch {
                showStatus("Swingg 无法启动。\n\(error.localizedDescription)")
            }
        }
    }

    private func startServer() throws {
        let files = FileManager.default
        try files.createDirectory(at: logURL.deletingLastPathComponent(), withIntermediateDirectories: true,
                                  attributes: [.posixPermissions: 0o700])
        if !files.fileExists(atPath: logURL.path) {
            files.createFile(atPath: logURL.path, contents: nil, attributes: [.posixPermissions: 0o600])
        }
        let log = try FileHandle(forWritingTo: logURL)
        defer { try? log.close() }
        try log.seekToEnd()
        let process = Process()
        process.executableURL = URL(fileURLWithPath: node)
        process.currentDirectoryURL = URL(fileURLWithPath: workspace, isDirectory: true)
        process.arguments = ["--import", "tsx", "src/web-server.ts"]
        var environment = ProcessInfo.processInfo.environment
        let nodeDirectory = URL(fileURLWithPath: node).deletingLastPathComponent().path
        let userDirectory = files.homeDirectoryForCurrentUser.path
        environment["PATH"] = [nodeDirectory, "\(userDirectory)/.local/bin", "/opt/homebrew/bin", "/usr/local/bin",
                               environment["PATH"] ?? "/usr/bin:/bin:/usr/sbin:/sbin"].joined(separator: ":")
        environment["SWIFTPOST_WORKSPACE"] = workspace
        environment["SWIFTPOST_RESOURCE_ROOT"] = workspace
        environment["SWIFTPOST_WEB_PORT"] = String(port)
        if let translator = Bundle.main.executableURL?.deletingLastPathComponent().appendingPathComponent("SwinggTranslate"),
           files.isExecutableFile(atPath: translator.path) {
            environment["SWIFTPOST_FEED_TRANSLATOR"] = translator.path
        }
        process.environment = environment
        process.standardInput = FileHandle.nullDevice
        process.standardOutput = log
        process.standardError = log
        try process.run()
        server = process
    }

    private func loadWorkbench() {
        webView.load(URLRequest(url: origin, cachePolicy: .reloadIgnoringLocalCacheData))
    }

    private func showStatus(_ message: String) {
        status.stringValue = message
        status.isHidden = false
        webView.isHidden = true
    }

    @objc private func reload() { start() }
    @objc private func revealLog() { NSWorkspace.shared.activateFileViewerSelecting([logURL]) }

    private struct PhoenixSettings: Decodable {
        let url: String
    }

    private func traceURL() async -> URL {
        let fallback = URL(string: "http://127.0.0.1:6006")!
        let request = URLRequest(url: origin.appendingPathComponent("api/integrations/phoenix"),
                                 cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 1.5)
        guard let (data, response) = try? await URLSession.shared.data(for: request),
              (response as? HTTPURLResponse)?.statusCode == 200,
              let settings = try? JSONDecoder().decode(PhoenixSettings.self, from: data),
              let url = URL(string: settings.url),
              ["http", "https"].contains(url.scheme?.lowercased() ?? "") else { return fallback }
        return url
    }

    @objc private func openTraces() {
        Task { @MainActor in
            openTrace(await traceURL())
        }
    }

    private func openTrace(_ url: URL) {
        if lastTraceURL == url && Date().timeIntervalSince(lastTraceOpenedAt) < 1 { return }
        lastTraceURL = url
        lastTraceOpenedAt = Date()
        let view = WKWebView(frame: .zero, configuration: WKWebViewConfiguration())
        view.navigationDelegate = self
        view.uiDelegate = self
        let trace = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1240, height: 860),
                             styleMask: [.titled, .closable, .miniaturizable, .resizable],
                             backing: .buffered, defer: false)
        trace.title = "Swingg · Trace"
        trace.contentView = view
        trace.isReleasedWhenClosed = false
        trace.center()
        trace.makeKeyAndOrderFront(nil)
        traceWindows.append(trace)
        view.load(URLRequest(url: url))
    }

    func windowWillUseStandardFrame(_ window: NSWindow, defaultFrame newFrame: NSRect) -> NSRect {
        window.screen?.visibleFrame ?? newFrame
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows: Bool) -> Bool {
        guard !window.isVisible else { return true }
        window.makeKeyAndOrderFront(nil)
        return false
    }

    func applicationWillTerminate(_ notification: Notification) {
        startup?.cancel()
        if server?.isRunning == true { server?.terminate() }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard webView === self.webView else { return }
        webView.isHidden = false
        status.isHidden = true
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        guard webView === self.webView else { return }
        if (error as NSError).code != NSURLErrorCancelled {
            showStatus("工作台连接失败。请按 ⌘R 重试。")
        }
    }

    private func isLocal(_ url: URL) -> Bool {
        url.scheme == origin.scheme && url.host == origin.host && url.port == origin.port
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == "openPlatform", message.frameInfo.isMainFrame,
              let url = message.frameInfo.request.url, isLocal(url),
              let payload = message.body as? [String: String],
              let platform = payload["platform"], let site = SocialSite(rawValue: platform),
              let account = payload["account"].flatMap(UUID.init(uuidString:)),
              let name = payload["accountName"] else { return }
        let key = "\(account.uuidString)/\(site.rawValue)"
        let browser = browsers[key] ?? PlatformBrowser(site: site, account: account, accountName: String(name.prefix(80)))
        browsers[key] = browser
        browser.show(url: payload["url"].flatMap(URL.init(string:)))
    }

    private func openExternal(_ url: URL) {
        if url.scheme == "https" || url.scheme == "http" { NSWorkspace.shared.open(url) }
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = navigationAction.request.url else { decisionHandler(.cancel); return }
        if webView !== self.webView {
            if ["http", "https", "about"].contains(url.scheme?.lowercased() ?? "") {
                decisionHandler(.allow)
            } else {
                decisionHandler(.cancel)
            }
            return
        }
        if navigationAction.targetFrame == nil || isLocal(url) || url.absoluteString == "about:blank" {
            decisionHandler(.allow)
        } else {
            if navigationAction.targetFrame?.isMainFrame == true && navigationAction.navigationType == .linkActivated {
                openExternal(url)
            }
            decisionHandler(.cancel)
        }
    }

    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        guard frame.isMainFrame, let url = frame.request.url, isLocal(url) else {
            completionHandler(nil)
            return
        }
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.canChooseDirectories = false
        panel.allowedContentTypes = [.jpeg, .png]
        panel.prompt = parameters.allowsMultipleSelection ? "添加图片" : "选择封面图"
        panel.beginSheetModal(for: window) { result in
            completionHandler(result == .OK ? panel.urls : nil)
        }
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = navigationAction.request.url { openExternal(url) }
        return nil
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        guard frame.isMainFrame, let url = frame.request.url, isLocal(url) else {
            completionHandler(false)
            return
        }
        let alert = NSAlert()
        alert.messageText = message
        alert.addButton(withTitle: "取消")
        let confirm = alert.addButton(withTitle: "删除")
        confirm.hasDestructiveAction = true
        alert.beginSheetModal(for: window) { response in
            completionHandler(response == .alertSecondButtonReturn)
        }
    }
}

@MainActor
private final class TitlebarZoomView: NSView {
    override var mouseDownCanMoveWindow: Bool { false }

    override func hitTest(_ point: NSPoint) -> NSView? {
        let local = convert(point, from: superview)
        guard bounds.contains(local), local.x >= 78 else { return nil }
        return self
    }

    override func mouseDown(with event: NSEvent) {
        guard let window else { return }
        if event.clickCount == 2 {
            switch UserDefaults.standard.string(forKey: "AppleActionOnDoubleClick") ?? "Maximize" {
            case "Minimize":
                window.performMiniaturize(nil)
            case "None":
                break
            default:
                window.performZoom(nil)
            }
            return
        }
        window.performDrag(with: event)
    }
}
