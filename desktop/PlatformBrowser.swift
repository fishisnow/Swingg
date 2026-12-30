import AppKit
import CryptoKit
import WebKit

enum SocialSite: String {
    case x, wechat_oa, xiaohongshu

    var label: String {
        switch self {
        case .x: "X"
        case .wechat_oa: "公众号"
        case .xiaohongshu: "小红书"
        }
    }

    var home: URL {
        switch self {
        case .x: URL(string: "https://x.com/home")!
        case .wechat_oa: URL(string: "https://mp.weixin.qq.com/")!
        case .xiaohongshu: URL(string: "https://www.xiaohongshu.com/explore")!
        }
    }

    func permits(_ url: URL) -> Bool {
        guard url.scheme == "https", let host = url.host?.lowercased(),
              url.port == nil || url.port == 443 else { return false }
        let domains: [String]
        switch self {
        case .x: domains = ["x.com", "twitter.com"]
        case .wechat_oa: domains = ["mp.weixin.qq.com", "weixin110.qq.com", "accounts.qq.com"]
        case .xiaohongshu: domains = ["xiaohongshu.com"]
        }
        return domains.contains { host == $0 || host.hasSuffix("." + $0) }
    }
}

@MainActor
final class PlatformBrowser: NSObject, WKNavigationDelegate, WKUIDelegate {
    private let site: SocialSite
    private let window: NSWindow
    private let view: WKWebView
    private let address = NSTextField(labelWithString: "")
    private let status = NSTextField(wrappingLabelWithString: "")
    private let back = NSButton(title: "返回", target: nil, action: nil)
    private let forward = NSButton(title: "前进", target: nil, action: nil)

    init(site: SocialSite, account: UUID, accountName: String) {
        self.site = site
        let bytes = Array(SHA256.hash(data: Data("\(account.uuidString)/\(site.rawValue)".utf8)).prefix(16))
        let id = UUID(uuid: (bytes[0], bytes[1], bytes[2], bytes[3], bytes[4], bytes[5], bytes[6], bytes[7],
                             bytes[8], bytes[9], bytes[10], bytes[11], bytes[12], bytes[13], bytes[14], bytes[15]))
        let config = WKWebViewConfiguration()
        config.websiteDataStore = WKWebsiteDataStore(forIdentifier: id)
        view = WKWebView(frame: .zero, configuration: config)
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1060, height: 790),
                          styleMask: [.titled, .closable, .resizable, .miniaturizable],
                          backing: .buffered, defer: false)
        super.init()
        window.title = "\(site.label) · \(accountName) — SwiftPost"
        window.isReleasedWhenClosed = false
        window.minSize = NSSize(width: 650, height: 480)
        window.center()
        window.setFrameAutosaveName("SwiftPostPlatformBrowser")
        view.navigationDelegate = self
        view.uiDelegate = self
        configureContent()
    }

    func show(url: URL? = nil) {
        window.makeKeyAndOrderFront(nil)
        if let url, site.permits(url) {
            view.load(URLRequest(url: url))
            return
        }
        if view.url == nil && !view.isLoading { home() }
    }

    private func configureContent() {
        back.target = self
        back.action = #selector(goBack)
        forward.target = self
        forward.action = #selector(goForward)
        let reload = NSButton(title: "刷新", target: self, action: #selector(refresh))
        let home = NSButton(title: "首页", target: self, action: #selector(home))
        let toolbar = NSStackView(views: [back, forward, reload, home, address])
        toolbar.spacing = 8
        toolbar.edgeInsets = NSEdgeInsets(top: 9, left: 12, bottom: 9, right: 12)
        let content = NSStackView(views: [toolbar, status, view])
        content.orientation = .vertical
        content.alignment = .leading
        view.widthAnchor.constraint(equalTo: content.widthAnchor).isActive = true
        toolbar.widthAnchor.constraint(equalTo: content.widthAnchor).isActive = true
        status.widthAnchor.constraint(equalTo: content.widthAnchor).isActive = true
        content.spacing = 0
        content.setClippingResistancePriority(.defaultLow, for: .vertical)
        address.textColor = .secondaryLabelColor
        address.lineBreakMode = .byTruncatingTail
        address.setContentHuggingPriority(.defaultLow, for: .horizontal)
        status.textColor = .secondaryLabelColor
        status.alignment = .center
        status.isHidden = true
        back.isEnabled = false
        forward.isEnabled = false
        window.contentView = content
    }

    @objc private func goBack() { view.goBack() }
    @objc private func goForward() { view.goForward() }
    @objc private func refresh() { if view.url != nil { view.reload() } else { home() } }
    @objc private func home() { view.load(URLRequest(url: site.home)) }

    private func showStatus(_ message: String) {
        status.stringValue = message
        status.isHidden = message.isEmpty
    }

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        showStatus("正在加载 \(site.label)…")
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        back.isEnabled = view.canGoBack
        forward.isEnabled = view.canGoForward
        address.stringValue = view.url?.host ?? site.home.host!
        showStatus("")
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        if (error as NSError).code != NSURLErrorCancelled {
            showStatus("加载失败。\(error.localizedDescription) 可点击刷新重试。")
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard action.targetFrame?.isMainFrame != false else { decisionHandler(.allow); return }
        guard let url = action.request.url, site.permits(url) else {
            if action.navigationType == .linkActivated {
                showStatus("该链接不属于 \(site.label)。当前窗口仅打开平台页面。")
            }
            decisionHandler(.cancel)
            return
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = action.request.url, site.permits(url) { view.load(action.request) }
        return nil
    }
}
