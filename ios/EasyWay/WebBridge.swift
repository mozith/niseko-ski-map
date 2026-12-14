import Foundation
import WebKit

/// One position as it comes from the phone, for the live dot on the map.
struct Fix {
    var t: Int64
    var lat: Double
    var lon: Double
    var acc: Double
    var alt: Double?
    var altAcc: Double?
    var heading: Double?
    var speed: Double?

    var sample: Sample { Sample(t: t, lat: lat, lon: lon, acc: acc, alt: alt, speed: speed) }

    var jsonText: String {
        func opt(_ v: Double?, _ digits: Int) -> String {
            guard let v, v.isFinite else { return "null" }
            return String(format: "%.\(digits)f", v)
        }
        return "{\"t\":\(t),\"lat\":\(String(format: "%.7f", lat)),\"lon\":\(String(format: "%.7f", lon)),"
            + "\"acc\":\(String(format: "%.1f", acc)),\"alt\":\(opt(alt, 1)),\"altAcc\":\(opt(altAcc, 1)),"
            + "\"heading\":\(opt(heading, 1)),\"speed\":\(opt(speed, 2))}"
    }
}

/// The app's half of the link with the web page (the page's half is `bridge.js`).
///
/// Page to app: messages on `window.webkit.messageHandlers.easyway`.
/// App to page: calls on `window.__easywayBridge`.
///
/// Use from the main thread only.
final class WebBridge: NSObject, WKScriptMessageHandler {
    static let handlerName = "easyway"
    /// How many saved positions go to the page in one call.
    static let batchSize = 2000
    /// While the app is in the background the page is offered its backlog this often at most (seconds).
    static let backgroundFlushGap: TimeInterval = 20

    let store: SampleStore
    weak var webView: WKWebView?

    /// The page asked for live positions (true) or no longer needs them (false).
    var onWantsLocation: ((Bool) -> Void)?
    var onWantsCompass: ((Bool) -> Void)?
    /// A recording was started (true) or stopped (false).
    var onRecording: ((Bool) -> Void)?
    var onKeepAwake: ((Bool) -> Void)?
    /// Extra facts for the page: `permission`, `precise`, `source`.
    var stateProvider: (() -> [String: Any])?

    /// False while the app is in the background (the page may be asleep then).
    var isActive = true

    private let script: String
    private let version: String
    private weak var controller: WKUserContentController?
    private var pageReady = false
    private var inFlight = false
    private var inFlightSince = Date.distantPast
    private var flushToken = 0
    private var lastBackgroundFlush = Date.distantPast
    private var lastFix: Fix?
    private var lastHeadingSent = Date.distantPast

    init(store: SampleStore, script: String, version: String) {
        self.store = store
        self.script = script
        self.version = version
    }

    func install(in controller: WKUserContentController) {
        self.controller = controller
        controller.add(self, name: Self.handlerName)
        refreshUserScript()
    }

    // MARK: - What the page sees when it starts

    private func stateObject() -> [String: Any] {
        var o: [String: Any] = stateProvider?() ?? [:]
        o["version"] = version
        o["recording"] = store.recording
        o["recordingSince"] = store.recording ? NSNumber(value: store.startedAt) : NSNull()
        return o
    }

    private func stateJSON() -> String {
        guard let data = try? JSONSerialization.data(withJSONObject: stateObject()),
              let text = String(data: data, encoding: .utf8) else { return "{}" }
        return text
    }

    /// Puts the bridge (with the newest facts) in place for the next page load.
    func refreshUserScript() {
        guard let controller else { return }
        controller.removeAllUserScripts()
        let source = "window.__easywayBoot = \(stateJSON());\n" + script
        controller.addUserScript(WKUserScript(source: source, injectionTime: .atDocumentStart, forMainFrameOnly: true))
    }

    /// Tells the page that something changed (recording, permission, which copy is shown).
    func pushState() {
        refreshUserScript()
        call("state(\(stateJSON()))")
    }

    // MARK: - Page life

    /// A new page is loading: it has asked for nothing yet.
    func pageWillLoad() {
        pageReady = false
        inFlight = false
        flushToken += 1
        onWantsLocation?(false)
        onWantsCompass?(false)
        onKeepAwake?(false)
    }

    /// The app came back to the front: show the newest position, then hand over the backlog.
    func resume() {
        isActive = true
        if let fix = lastFix, Date().timeIntervalSince1970 * 1000 - Double(fix.t) < 10_000 {
            call("fix(\(fix.jsonText))")
        }
        if inFlight && Date().timeIntervalSince(inFlightSince) > 2 {
            // The earlier hand-over never came back. Offer again; the page skips what it already has.
            inFlight = false
            flushToken += 1
        }
        flush()
    }

    // MARK: - App to page

    /// New positions from the phone. Saves them if a recording is on, moves the live dot if the page is awake.
    func receive(_ fixes: [Fix]) {
        guard let newest = fixes.last else { return }
        lastFix = newest
        if store.recording {
            for f in fixes { store.add(f.sample) }
        }
        if isActive { call("fix(\(newest.jsonText))") }
        flush()
    }

    func deliverLastFixIfFresh() {
        guard isActive, let fix = lastFix, Date().timeIntervalSince1970 * 1000 - Double(fix.t) < 5_000 else { return }
        call("fix(\(fix.jsonText))")
    }

    func deliverError(code: Int, message: String) {
        guard isActive else { return }
        let text = (try? JSONSerialization.data(withJSONObject: [message])).flatMap { String(data: $0, encoding: .utf8) } ?? "[\"\"]"
        call("error(\(code), \(text)[0])")
    }

    func deliverHeading(degrees: Double, accuracy: Double) {
        guard isActive, degrees.isFinite else { return }
        let now = Date()
        guard now.timeIntervalSince(lastHeadingSent) >= 0.05 else { return }
        lastHeadingSent = now
        call(String(format: "heading(%.1f, %.1f)", degrees, accuracy.isFinite ? accuracy : -1))
    }

    /// Hands the page the positions it has not taken yet, oldest first, one batch at a time.
    func flush() {
        guard pageReady, !inFlight, let webView, store.pendingCount > 0 else { return }
        if !isActive {
            guard Date().timeIntervalSince(lastBackgroundFlush) >= Self.backgroundFlushGap else { return }
            lastBackgroundFlush = Date()
        }
        let batch = store.pending(limit: Self.batchSize)
        let json = "[" + batch.map(\.jsonText).joined(separator: ",") + "]"
        inFlight = true
        inFlightSince = Date()
        flushToken += 1
        let token = flushToken
        webView.evaluateJavaScript("window.__easywayBridge ? window.__easywayBridge.samples(\(json)) : 0") { [weak self] result, _ in
            guard let self else { return }
            let taken = (result as? NSNumber)?.int64Value ?? 0
            if taken > 0 { self.store.ack(upTo: taken) }
            guard token == self.flushToken else { return }
            self.inFlight = false
            if taken > 0 { self.flush() }
        }
    }

    private func call(_ expression: String) {
        webView?.evaluateJavaScript("window.__easywayBridge && window.__easywayBridge.\(expression); undefined", completionHandler: nil)
    }

    // MARK: - Page to app

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame,
              let body = message.body as? [String: Any],
              let type = body["type"] as? String else { return }
        let on = (body["on"] as? Bool) ?? false
        switch type {
        case "location":
            onWantsLocation?(on)
        case "compass":
            onWantsCompass?(on)
        case "startRecording":
            let now = Int64(Date().timeIntervalSince1970 * 1000)
            if store.start(now: now) { onRecording?(true) }
            pushState()
        case "stopRecording":
            if store.stop() { onRecording?(false) }
            pushState()
            flush()
        case "keepAwake":
            onKeepAwake?(on)
        case "ready":
            pageReady = true
            flush()
        case "resend":
            store.rewind()
            inFlight = false
            flushToken += 1
            flush()
        default:
            break
        }
    }
}
