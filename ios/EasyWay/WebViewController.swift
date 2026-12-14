import Network
import UIKit
import WebKit

/// The whole app: one full-screen web view showing the ski map.
/// It loads the live page; with no network it shows the copy packed inside the app.
final class WebViewController: UIViewController, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate {
    private enum Source: String { case live, bundled }

    private static let paper = UIColor(red: 0xF4 / 255, green: 0xF1 / 255, blue: 0xEA / 255, alpha: 1)
    /// How long the live page gets to answer before the packed copy is shown (seconds).
    private static let liveWait: TimeInterval = 8

    private let liveURL: URL
    private let store: SampleStore
    private let bridge: WebBridge
    private let location = LocationService()
    private let local: LocalSchemeHandler
    private let monitor = NWPathMonitor()

    private var webView: WKWebView!
    private var source = Source.live
    private var online = true
    private var liveTimer: Timer?
    private var themeWatch: NSKeyValueObservation?
    private var lightPage = true
    private let notice = UILabel()
    /// Files the page offered to save (a day's track, say), by download.
    private var savedFiles: [ObjectIdentifier: URL] = [:]

    init() {
        let info = Bundle.main.infoDictionary ?? [:]
        let address = (info["EasyWayLiveURL"] as? String) ?? ""
        liveURL = URL(string: address) ?? URL(string: "https://example.com/")!

        let support = (FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory).appendingPathComponent("EasyWay", isDirectory: true)
        store = SampleStore(directory: support)

        let script = Bundle.main.url(forResource: "bridge", withExtension: "js")
            .flatMap { try? String(contentsOf: $0, encoding: .utf8) } ?? ""
        let version = (info["CFBundleShortVersionString"] as? String) ?? "1.0"
        bridge = WebBridge(store: store, script: script, version: version)

        let webRoot = (Bundle.main.resourceURL ?? Bundle.main.bundleURL).appendingPathComponent("web", isDirectory: true)
        local = LocalSchemeHandler(root: webRoot)
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("not used") }

    override var preferredStatusBarStyle: UIStatusBarStyle { lightPage ? .darkContent : .lightContent }

    // MARK: - Set-up

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = Self.paper

        let config = WKWebViewConfiguration()
        config.allowsInlineMediaPlayback = true
        config.setURLSchemeHandler(local, forURLScheme: LocalSchemeHandler.scheme)
        bridge.stateProvider = { [weak self] in
            guard let self else { return [:] }
            return ["permission": self.location.permission, "precise": self.location.precise, "source": self.source.rawValue]
        }
        bridge.install(in: config.userContentController)

        webView = WKWebView(frame: view.bounds, configuration: config)
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.isOpaque = false
        webView.backgroundColor = Self.paper
        webView.scrollView.backgroundColor = Self.paper
        // The page lays itself out around the notch and the home bar, so it gets the whole screen.
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        // No rubber-band pull, so nothing looks like "pull to refresh".
        webView.scrollView.bounces = false
        webView.scrollView.alwaysBounceVertical = false
        webView.scrollView.showsVerticalScrollIndicator = false
        webView.scrollView.showsHorizontalScrollIndicator = false
        webView.allowsBackForwardNavigationGestures = false
        webView.allowsLinkPreview = false
        #if DEBUG
        if #available(iOS 16.4, *) { webView.isInspectable = true }
        #endif
        webView.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(webView)
        NSLayoutConstraint.activate([
            webView.topAnchor.constraint(equalTo: view.topAnchor),
            webView.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            webView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: view.trailingAnchor)
        ])
        bridge.webView = webView

        notice.text = "The map could not open.\nCheck the signal, then close the app and open it again."
        notice.numberOfLines = 0
        notice.textAlignment = .center
        notice.textColor = .darkGray
        notice.font = .preferredFont(forTextStyle: .body)
        notice.isHidden = true
        notice.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(notice)
        NSLayoutConstraint.activate([
            notice.centerYAnchor.constraint(equalTo: view.centerYAnchor),
            notice.leadingAnchor.constraint(equalTo: view.layoutMarginsGuide.leadingAnchor),
            notice.trailingAnchor.constraint(equalTo: view.layoutMarginsGuide.trailingAnchor)
        ])

        themeWatch = webView.observe(\.themeColor, options: [.new]) { [weak self] web, _ in
            DispatchQueue.main.async { self?.themeChanged(web.themeColor) }
        }

        wire()

        let centre = NotificationCenter.default
        centre.addObserver(self, selector: #selector(didEnterBackground), name: UIApplication.didEnterBackgroundNotification, object: nil)
        centre.addObserver(self, selector: #selector(willEnterForeground), name: UIApplication.willEnterForegroundNotification, object: nil)
        centre.addObserver(self, selector: #selector(willTerminate), name: UIApplication.willTerminateNotification, object: nil)

        monitor.pathUpdateHandler = { [weak self] path in
            DispatchQueue.main.async { self?.online = path.status == .satisfied }
        }
        monitor.start(queue: DispatchQueue.global(qos: .utility))

        // A recording that was on when the app was closed carries on, unless it is from another day.
        store.stopIfStale(now: Int64(Date().timeIntervalSince1970 * 1000))
        location.recording = store.recording
        loadLive()
    }

    private func wire() {
        bridge.onWantsLocation = { [weak self] on in
            guard let self else { return }
            self.location.wantsLive = on
            if on {
                if self.location.isDenied { self.tellDenied() } else { self.bridge.deliverLastFixIfFresh() }
            }
        }
        bridge.onWantsCompass = { [weak self] on in self?.location.wantsCompass = on }
        bridge.onRecording = { [weak self] on in
            guard let self else { return }
            self.location.recording = on
            if on && self.location.isDenied { self.tellDenied() }
        }
        bridge.onKeepAwake = { on in UIApplication.shared.isIdleTimerDisabled = on }

        location.onFixes = { [weak self] fixes in self?.bridge.receive(fixes) }
        location.onHeading = { [weak self] degrees, accuracy in self?.bridge.deliverHeading(degrees: degrees, accuracy: accuracy) }
        location.onDenied = { [weak self] in self?.tellDenied() }
        location.onAuthorizationChange = { [weak self] in
            guard let self else { return }
            self.bridge.pushState()
            if self.location.isDenied && (self.location.wantsLive || self.location.recording) { self.tellDenied() }
        }
    }

    private func tellDenied() {
        bridge.deliverError(code: 1, message: "Location is switched off for this app. Turn it on in Settings, Easy Way, Location.")
    }

    // MARK: - Loading

    private func loadLive() {
        source = .live
        notice.isHidden = true
        bridge.refreshUserScript()
        liveTimer?.invalidate()
        liveTimer = Timer.scheduledTimer(withTimeInterval: Self.liveWait, repeats: false) { [weak self] _ in
            // Too slow (weak signal on the hill): show the packed copy instead.
            self?.loadBundled()
        }
        webView.load(URLRequest(url: liveURL, cachePolicy: .useProtocolCachePolicy, timeoutInterval: Self.liveWait + 2))
    }

    private func loadBundled() {
        liveTimer?.invalidate()
        liveTimer = nil
        guard local.hasStartPage else {
            webView.stopLoading()
            notice.isHidden = false
            return
        }
        source = .bundled
        notice.isHidden = true
        bridge.refreshUserScript()
        webView.stopLoading()
        webView.load(URLRequest(url: LocalSchemeHandler.startURL))
    }

    /// Our own pages: the live site (and its older versions beside it) and the packed copy.
    private func isOurs(_ url: URL) -> Bool {
        let scheme = url.scheme?.lowercased() ?? ""
        if scheme == LocalSchemeHandler.scheme { return true }
        guard scheme == liveURL.scheme?.lowercased(), url.host?.lowercased() == liveURL.host?.lowercased() else { return false }
        var base = liveURL.pathExtension.isEmpty ? liveURL.path : liveURL.deletingLastPathComponent().path
        if !base.hasSuffix("/") { base += "/" }
        return (url.path + "/").hasPrefix(base)
    }

    private func openOutside(_ url: URL) {
        let scheme = url.scheme?.lowercased() ?? ""
        guard ["http", "https", "mailto", "tel", "sms", "maps"].contains(scheme) else { return }
        UIApplication.shared.open(url)
    }

    // MARK: - WKNavigationDelegate

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = navigationAction.request.url else { decisionHandler(.allow); return }
        let scheme = url.scheme?.lowercased() ?? ""
        let newWindow = navigationAction.targetFrame == nil
        let mainFrame = navigationAction.targetFrame?.isMainFrame ?? true

        if navigationAction.shouldPerformDownload {
            // A "save this file" link: hand the file to the iPhone's share sheet.
            decisionHandler(.download)
            return
        }
        if ["blob", "data"].contains(scheme) && mainFrame {
            // Never let a loose file take the place of the map.
            decisionHandler(.cancel)
            return
        }
        if !mainFrame || scheme == "about" {
            decisionHandler(newWindow ? .cancel : .allow)
            return
        }
        if isOurs(url) {
            if newWindow {
                // A link that wanted a new tab: there are no tabs here, so open it in place.
                decisionHandler(.cancel)
                webView.load(navigationAction.request)
            } else {
                decisionHandler(.allow)
            }
            return
        }
        // Every other site opens in Safari.
        decisionHandler(.cancel)
        openOutside(url)
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse, decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        if navigationResponse.isForMainFrame, source == .live,
           let http = navigationResponse.response as? HTTPURLResponse, http.statusCode >= 400 {
            // The live site answered with an error page: use the packed copy.
            decisionHandler(.cancel)
            loadBundled()
            return
        }
        if navigationResponse.isForMainFrame && !navigationResponse.canShowMIMEType {
            decisionHandler(.download)
            return
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
    }

    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
        download.delegate = self
    }

    // MARK: - WKDownloadDelegate (the page saves a file: show the share sheet)

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let name = (suggestedFilename as NSString).lastPathComponent
        let file = folder.appendingPathComponent(name.isEmpty ? "file" : name)
        savedFiles[ObjectIdentifier(download)] = file
        completionHandler(file)
    }

    func downloadDidFinish(_ download: WKDownload) {
        guard let file = savedFiles.removeValue(forKey: ObjectIdentifier(download)) else { return }
        guard viewIfLoaded?.window != nil, presentedViewController == nil else { return }
        let sheet = UIActivityViewController(activityItems: [file], applicationActivities: nil)
        sheet.popoverPresentationController?.sourceView = view
        sheet.popoverPresentationController?.sourceRect = CGRect(x: view.bounds.midX, y: view.bounds.midY, width: 1, height: 1)
        present(sheet, animated: true)
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        savedFiles.removeValue(forKey: ObjectIdentifier(download))
    }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        liveTimer?.invalidate()
        liveTimer = nil
        // The old page is gone; the new one has asked for nothing yet.
        bridge.pageWillLoad()
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        let code = (error as NSError).code
        if code == NSURLErrorCancelled || code == 102 { return } // we stopped it ourselves
        if source == .live {
            loadBundled()
        } else {
            notice.isHidden = false
        }
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        liveTimer?.invalidate()
        liveTimer = nil
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        // The phone closed the page to free memory. Open it again; saved positions are still here.
        bridge.pageWillLoad()
        if online { loadLive() } else { loadBundled() }
    }

    // MARK: - WKUIDelegate

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = navigationAction.request.url {
            if isOurs(url) { webView.load(navigationAction.request) } else { openOutside(url) }
        }
        return nil
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler() })
        show(alert, orElse: completionHandler)
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(false) })
        alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler(true) })
        show(alert) { completionHandler(false) }
    }

    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (String?) -> Void) {
        let alert = UIAlertController(title: nil, message: prompt, preferredStyle: .alert)
        alert.addTextField { $0.text = defaultText }
        alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(nil) })
        alert.addAction(UIAlertAction(title: "OK", style: .default) { [weak alert] _ in completionHandler(alert?.textFields?.first?.text ?? "") })
        show(alert) { completionHandler(nil) }
    }

    private func show(_ alert: UIAlertController, orElse fallback: @escaping () -> Void) {
        guard viewIfLoaded?.window != nil, presentedViewController == nil else { fallback(); return }
        present(alert, animated: true)
    }

    // MARK: - App life

    @objc private func didEnterBackground() {
        bridge.isActive = false
        location.inBackground = true
        store.sync()
    }

    @objc private func willEnterForeground() {
        location.inBackground = false
        bridge.resume()
        // Showing the packed copy and the network is back: return to the live page (never in the middle of a recording).
        if source == .bundled && online && !store.recording { loadLive() }
    }

    @objc private func willTerminate() {
        store.sync()
    }

    private func themeChanged(_ colour: UIColor?) {
        var r: CGFloat = 1, g: CGFloat = 1, b: CGFloat = 1, a: CGFloat = 1
        if let colour, colour.getRed(&r, green: &g, blue: &b, alpha: &a) {
            lightPage = (0.299 * r + 0.587 * g + 0.114 * b) > 0.55
            view.backgroundColor = colour
            webView.backgroundColor = colour
            webView.scrollView.backgroundColor = colour
        } else {
            lightPage = true
        }
        setNeedsStatusBarAppearanceUpdate()
    }
}
