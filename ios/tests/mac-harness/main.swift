// Runs the app's real bridge code (WebBridge, SampleStore, LocalSchemeHandler, bridge.js)
// inside a real WebKit web view on this Mac, with pretend GPS positions.
// It is the nearest thing to running the iPhone app when no iPhone simulator is installed.
// Run it with tests/mac-harness/run.sh. It shows no window and needs nothing installed.
import AppKit
import WebKit

let args = CommandLine.arguments
guard args.count >= 3 else {
    print("usage: harness <ios folder> <folder for pictures> [live address | -]")
    exit(2)
}
let iosDir = URL(fileURLWithPath: args[1], isDirectory: true)
let shotsDir = URL(fileURLWithPath: args[2], isDirectory: true)
let liveAddress = args.count > 3 && args[3] != "-" ? args[3] : nil

var passed = 0
var failed = 0
func check(_ ok: Bool, _ name: String) {
    if ok { passed += 1; print("  ok    \(name)") } else { failed += 1; print("  FAIL  \(name)") }
}
func info(_ text: String) { print("  info  \(text)") }

final class Nav: NSObject, WKNavigationDelegate {
    var onCommit: (() -> Void)?
    var commits = 0
    var failure: String?
    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) { commits += 1; onCommit?() }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { failure = error.localizedDescription }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { failure = error.localizedDescription }
}

@MainActor
func js(_ web: WKWebView, _ code: String) async -> Any? {
    await withCheckedContinuation { (c: CheckedContinuation<Any?, Never>) in
        web.evaluateJavaScript(code) { result, error in
            if let error { c.resume(returning: "JS-ERROR: \(error.localizedDescription)") } else { c.resume(returning: result) }
        }
    }
}
@MainActor
func jsText(_ web: WKWebView, _ code: String) async -> String {
    let r = await js(web, code)
    if let s = r as? String { return s }
    if let n = r as? NSNumber { return n.stringValue }
    return r == nil ? "undefined" : "\(r!)"
}
func pause(_ seconds: Double) async { try? await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000)) }
@MainActor
func waitUntil(_ seconds: Double, _ test: @MainActor () async -> Bool) async -> Bool {
    let end = Date().addingTimeInterval(seconds)
    while Date() < end {
        if await test() { return true }
        await pause(0.1)
    }
    return await test()
}
@MainActor
func waitLoaded(_ web: WKWebView, _ nav: Nav, from commits: Int) async -> Bool {
    await waitUntil(25) {
        if nav.failure != nil { return true }
        guard nav.commits > commits, !web.isLoading else { return false }
        return await jsText(web, "document.readyState") == "complete"
    }
}
@MainActor
func snapshot(_ web: WKWebView, _ name: String) async {
    let image: NSImage? = await withCheckedContinuation { c in
        web.takeSnapshot(with: nil) { image, _ in c.resume(returning: image) }
    }
    guard let image, let tiff = image.tiffRepresentation, let rep = NSBitmapImageRep(data: tiff),
          let png = rep.representation(using: .png, properties: [:]) else { info("no picture for \(name)"); return }
    try? FileManager.default.createDirectory(at: shotsDir, withIntermediateDirectories: true)
    let url = shotsDir.appendingPathComponent(name)
    try? png.write(to: url)
    info("picture saved: \(url.path)")
}

func fix(_ t: Int64, _ lat: Double, _ lon: Double, speed: Double? = 6.5) -> Fix {
    Fix(t: t, lat: lat, lon: lon, acc: 4.8, alt: 640.2, altAcc: 3.0, heading: 200, speed: speed)
}
func nowMs() -> Int64 { Int64(Date().timeIntervalSince1970 * 1000) }

@MainActor
func run() async {
    let fm = FileManager.default
    let storeDir = fm.temporaryDirectory.appendingPathComponent("easyway-harness-\(UUID().uuidString)", isDirectory: true)
    defer { try? fm.removeItem(at: storeDir) }

    guard let script = try? String(contentsOf: iosDir.appendingPathComponent("EasyWay/bridge.js"), encoding: .utf8) else {
        print("bridge.js not found"); failed += 1; return
    }
    let store = SampleStore(directory: storeDir)
    // Collects the page's own errors, so a page problem can be told apart from a bridge problem.
    let diagnostics = "window.__t_errors = []; window.addEventListener('error', function (e) { __t_errors.push(String(e.message || e) + ' @' + String(e.filename || '').split('/').pop() + ':' + e.lineno); }); window.addEventListener('unhandledrejection', function (e) { __t_errors.push('rejected: ' + String(e.reason && e.reason.message || e.reason)); }); window.__t_raf = 0; (function tick() { window.__t_raf++; requestAnimationFrame(tick); })();\n"
    let bridge = WebBridge(store: store, script: diagnostics + script, version: "harness")
    var source = "bundled"
    bridge.stateProvider = { ["permission": "whenInUse", "precise": true, "source": source] }
    var wantsLocation: [Bool] = []
    var wantsCompass: [Bool] = []
    var recordingCalls: [Bool] = []
    var awakeCalls: [Bool] = []
    bridge.onWantsLocation = { wantsLocation.append($0) }
    bridge.onWantsCompass = { wantsCompass.append($0) }
    bridge.onRecording = { recordingCalls.append($0) }
    bridge.onKeepAwake = { awakeCalls.append($0) }

    let handler = LocalSchemeHandler(root: iosDir.appendingPathComponent("web", isDirectory: true))
    let config = WKWebViewConfiguration()
    config.setURLSchemeHandler(handler, forURLScheme: LocalSchemeHandler.scheme)
    bridge.install(in: config.userContentController)
    let size = NSRect(x: 0, y: 0, width: 393, height: 852)
    let web = WKWebView(frame: size, configuration: config)
    let nav = Nav()
    nav.onCommit = { bridge.pageWillLoad() }
    web.navigationDelegate = nav
    bridge.webView = web
    // A window far off the screen, so nothing shows up on the Mac. The page only draws its map when
    // it believes it is visible, so this test (and only this test, never the app) switches off
    // WebKit's "is my window covered?" check.
    let quiet = Selector(("_setWindowOcclusionDetectionEnabled:"))
    if web.responds(to: quiet) { _ = web.perform(quiet, with: nil) }
    let window = NSWindow(contentRect: NSRect(x: -20000, y: -20000, width: size.width, height: size.height), styleMask: [.borderless], backing: .buffered, defer: false)
    window.contentView = web
    window.ignoresMouseEvents = true
    window.hasShadow = false
    window.orderBack(nil)

    // ---------------------------------------------------------------- 1
    print("1. The copy packed in the app opens from easyway://local/")
    check(handler.hasStartPage, "the packed copy has an index.html")
    var commits = nav.commits
    // A page that asks for a position in its very first script: the request must not be lost.
    web.loadHTMLString("<script>window.__early = navigator.geolocation.watchPosition(function(){}, function(){});</script>", baseURL: URL(string: "easyway://local/early.html"))
    _ = await waitLoaded(web, nav, from: commits)
    await pause(0.3)
    check(wantsLocation.last == true, "a request made in the page's first script reaches the app after the page-change reset (\(wantsLocation))")
    wantsLocation = []

    commits = nav.commits
    web.load(URLRequest(url: LocalSchemeHandler.startURL))
    let loaded = await waitLoaded(web, nav, from: commits)
    check(loaded && nav.failure == nil, "the page loads (\(nav.failure ?? "no error"))")
    let facts = await jsText(web, """
    JSON.stringify({
      isNative: !!(window.__easywayNative && window.__easywayNative.isNative),
      version: window.__easywayNative && window.__easywayNative.version,
      source: window.__easywayNative && window.__easywayNative.source,
      origin: location.origin, protocol: location.protocol,
      secure: window.isSecureContext, subtle: !!(window.crypto && crypto.subtle),
      serviceWorker: 'serviceWorker' in navigator, wakeLock: !!navigator.wakeLock, share: !!navigator.share,
      geoIsOurs: String(navigator.geolocation && navigator.geolocation.watchPosition).indexOf('[native code]') < 0,
      storage: (function () { try { localStorage.setItem('__t', '1'); return localStorage.getItem('__t'); } catch (e) { return 'ERR ' + e; } })(),
      requestPermission: typeof (window.DeviceOrientationEvent && DeviceOrientationEvent.requestPermission)
    })
    """)
    info("page facts: \(facts)")
    check(facts.contains("\"isNative\":true"), "window.__easywayNative is there before the page's scripts")
    check(facts.contains("\"version\":\"harness\"") && facts.contains("\"source\":\"bundled\""), "it carries the app's version and which copy is shown")
    check(facts.contains("\"geoIsOurs\":true"), "navigator.geolocation is the app's version in real WebKit")
    check(facts.contains("\"storage\":\"1\""), "the packed copy can keep settings (localStorage works)")
    check(facts.contains("\"requestPermission\":\"function\""), "DeviceOrientationEvent.requestPermission exists")
    _ = await js(web, "fetch('data.json').then(function (r) { return r.json(); }).then(function (j) { window.__t_fetch = 'ok ' + Object.keys(j).length; }).catch(function (e) { window.__t_fetch = 'ERR ' + e; }); undefined")
    let fetched = await waitUntil(10) { await jsText(web, "window.__t_fetch || ''").hasPrefix("ok") }
    check(fetched, "the page can fetch its data files from the packed copy (\(await jsText(web, "window.__t_fetch || 'no answer'")))")
    let missing = await jsText(web, "fetch('no-such-file.json').then(function (r) { window.__t_404 = r.status; }).catch(function (e) { window.__t_404 = 'ERR'; }); 1")
    _ = missing
    _ = await waitUntil(5) { await jsText(web, "String(window.__t_404 || '')") != "" }
    check(await jsText(web, "String(window.__t_404)") == "404", "a missing file answers 404")
    _ = await js(web, "fetch('../../etc/hosts').then(function (r) { window.__t_up = r.status; }).catch(function (e) { window.__t_up = 'ERR'; }); 1")
    _ = await waitUntil(5) { await jsText(web, "String(window.__t_up || '')") != "" }
    check(await jsText(web, "String(window.__t_up)") != "200", "nothing outside the packed folder can be read")

    // ---------------------------------------------------------------- 2
    print("2. Live position: page asks, app answers")
    wantsLocation = []
    _ = await js(web, """
    window.__t_fixes = [];
    window.__t_watch = navigator.geolocation.watchPosition(
      function (p) { __t_fixes.push([p.coords.latitude, p.coords.longitude, p.coords.accuracy, p.coords.altitude, p.coords.altitudeAccuracy, p.coords.heading, p.coords.speed, p.timestamp]); },
      function (e) { __t_fixes.push('ERR' + e.code); }, { enableHighAccuracy: true });
    undefined
    """)
    check(await waitUntil(3) { wantsLocation.contains(true) }, "the app hears that the page wants positions")
    let t0 = nowMs()
    bridge.receive([fix(t0, 42.8621234, 140.7045678)])
    check(await waitUntil(3) { await jsText(web, "__t_fixes.length") == "1" }, "the position reaches the page's watchPosition callback")
    let first = await jsText(web, "JSON.stringify(__t_fixes[0])")
    check(first == "[42.8621234,140.7045678,4.8,640.2,3,200,6.5,\(t0)]", "with the standard fields and values (\(first))")
    bridge.deliverError(code: 1, message: "Location is switched off for this app.")
    check(await waitUntil(3) { await jsText(web, "String(__t_fixes[1])") == "ERR1" }, "a refusal reaches the page as error code 1")

    // The web app's own start button, if this version of the page has one.
    let hasStart = await jsText(web, "String(!!document.getElementById('btn-start'))") == "true"
    if hasStart {
        _ = await js(web, "document.getElementById('btn-start').click(); undefined")
        await pause(0.5)
        bridge.receive([fix(nowMs(), 42.86215, 140.70455, speed: 0)])
        await pause(2.5)
        info("the page's own status line after a native position: \"\(await jsText(web, "(document.getElementById('status') || {}).textContent || ''"))\"")
        info("compass asked for by the page's own code: \(wantsCompass)")
    } else {
        info("this version of the page has no #btn-start; skipped the page's own start flow")
    }
    bridge.deliverHeading(degrees: 123.4, accuracy: 5)
    _ = await js(web, "window.addEventListener('deviceorientation', function (e) { window.__t_head = e.webkitCompassHeading; }); undefined")
    check(await waitUntil(3) { wantsCompass.contains(true) }, "listening for the compass switches it on in the app")
    await pause(0.1)
    bridge.deliverHeading(degrees: 271.4, accuracy: 5)
    check(await waitUntil(3) { await jsText(web, "String(window.__t_head)") == "271.4" }, "a heading arrives as a deviceorientation event with webkitCompassHeading")
    await pause(1.0)
    info("page health: " + (await jsText(web, "JSON.stringify({ errors: __t_errors.slice(0, 6), frames: __t_raf, visible: document.visibilityState, webgl: (function () { try { return !!document.createElement('canvas').getContext('webgl2'); } catch (e) { return 'ERR ' + e; } })(), canvas: !!document.querySelector('canvas'), status: (document.getElementById('status') || {}).textContent })")))
    await snapshot(web, "mac-webkit-bundled-copy.png")

    // ---------------------------------------------------------------- 3
    print("3. Recording with the page asleep, then the hand-over")
    _ = await js(web, "window.__easywayNative.startRecording(); undefined")
    check(await waitUntil(3) { store.recording }, "startRecording reaches the app")
    check(recordingCalls == [true], "the app is told once to keep GPS on in the background")
    check(await waitUntil(3) { await jsText(web, "String(window.__easywayNative.recording) + typeof window.__easywayNative.recordingSince") == "truenumber" }, "the page sees recording = true")
    _ = await js(web, "window.__easywayNative.startRecording(); undefined")
    await pause(0.3)
    check(recordingCalls == [true], "a second startRecording changes nothing")

    let before = await jsText(web, "__t_fixes.length")
    bridge.isActive = false   // the phone is locked
    let base = nowMs() + 1000
    let total = 4500
    var batch: [Fix] = []
    for i in 0..<total {
        batch.append(fix(base + Int64(i) * 1000, 42.8621 - Double(i) * 0.00001, 140.7045 + Double(i) * 0.00001))
        if batch.count == 3 { bridge.receive(batch); batch = [] }   // the phone often hands over a few at a time
    }
    if !batch.isEmpty { bridge.receive(batch) }
    bridge.receive([fix(base, 42.0, 140.0)])                       // an out-of-order straggler
    check(store.samples.count == total, "the app kept all \(total) positions while the page was asleep (\(store.samples.count))")
    check(store.pendingCount == total, "none handed over yet, because the page has not defined onSamples")
    await pause(0.3)
    check(await jsText(web, "__t_fixes.length") == before, "the sleeping page was not sent thousands of live positions")

    _ = await js(web, """
    window.__t_batches = []; window.__t_all = [];
    window.__easywayNative.onSamples = function (list) { __t_batches.push(list.length); for (var i = 0; i < list.length; i++) __t_all.push(list[i]); };
    undefined
    """)
    bridge.resume()           // the phone is unlocked
    check(await waitUntil(10) { store.pendingCount == 0 }, "after the page defines onSamples and the app comes back, the backlog is handed over")
    check(await jsText(web, "JSON.stringify(__t_batches)") == "[2000,2000,500]", "in batches, oldest first (\(await jsText(web, "JSON.stringify(__t_batches)")))")
    let orderOK = await jsText(web, "String(__t_all.length === \(total) && __t_all.every(function (s, i) { return i === 0 || s.t > __t_all[i - 1].t; }) && __t_all[0].t === \(base) && __t_all[\(total - 1)].t === \(base + Int64(total - 1) * 1000))")
    check(orderOK == "true", "every position exactly once, in time order")
    let shape = await jsText(web, "JSON.stringify(__t_all[0]) + ' ' + Object.keys(__t_all[0]).sort().join(',')")
    check(shape.hasSuffix(" acc,alt,lat,lon,speed,t"), "a sample is { t, lat, lon, acc, alt, speed } (\(shape))")
    check(await waitUntil(3) { await jsText(web, "__t_fixes.length") != before }, "and the live dot gets the newest position on return")

    // one more while awake
    let tLive = base + Int64(total) * 1000
    bridge.receive([fix(tLive, 42.80, 140.75)])
    check(await waitUntil(3) { store.pendingCount == 0 && store.ackedT == tLive }, "while the page is awake each new position is handed over at once")
    check(await jsText(web, "String(__t_all.length)") == String(total + 1), "and arrives once")

    // ---------------------------------------------------------------- 4
    print("4. Nothing is lost if the app is closed by surprise")
    store.sync()
    let again = SampleStore(directory: storeDir)
    check(again.samples.count == total + 1 && again.recording && again.ackedT == tLive, "a fresh start reads back all positions, the recording flag and how far the page got (\(again.samples.count))")
    check(again.samples.first == store.samples.first && again.samples.last == store.samples.last, "the saved positions are the same as the ones in memory")
    if let h = try? FileHandle(forWritingTo: storeDir.appendingPathComponent("samples.jsonl")) {
        _ = try? h.seekToEnd()
        try? h.write(contentsOf: Data("{\"t\":99999999999999,\"lat\":42.8".utf8))   // a line cut off half way
        try? h.close()
    }
    let torn = SampleStore(directory: storeDir)
    check(torn.samples.count == total + 1, "a half-written last line is skipped, the rest is kept")
    let bytes = ((try? fm.attributesOfItem(atPath: storeDir.appendingPathComponent("samples.jsonl").path))?[.size] as? NSNumber)?.intValue ?? 0
    info("the file for \(total + 1) positions (about \(total / 3600) h 15 min of skiing) is \(bytes / 1024) KB")

    // ---------------------------------------------------------------- 5
    print("5. The page reloads in the middle of a recording")
    commits = nav.commits
    web.reload()
    _ = await waitLoaded(web, nav, from: commits)
    let afterReload = await jsText(web, "JSON.stringify([window.__easywayNative.recording, typeof window.__easywayNative.recordingSince, typeof window.__easywayNative.onSamples])")
    check(afterReload.hasPrefix("[true,\"number\""), "the new page learns at once that a recording is on (\(afterReload))")
    bridge.receive([fix(tLive + 1000, 42.81, 140.76)])
    check(store.pendingCount == 1, "positions wait again until the new page defines onSamples")
    _ = await js(web, "window.__t_all = []; window.__easywayNative.onSamples = function (list) { for (var i = 0; i < list.length; i++) __t_all.push(list[i].t); }; undefined")
    check(await waitUntil(5) { store.pendingCount == 0 }, "then they are handed over")
    check(await jsText(web, "JSON.stringify(__t_all)") == "[\(tLive + 1000)]", "only the ones the old page had not taken")
    _ = await js(web, "window.__t_all = []; window.__easywayNative.resend(); undefined")
    check(await waitUntil(10) { await jsText(web, "String(__t_all.length)") == String(total + 2) }, "resend() gives a page that lost its copy the whole day again (\(await jsText(web, "String(__t_all.length)")))")
    check(await waitUntil(5) { store.pendingCount == 0 }, "and the app is caught up afterwards")

    // ---------------------------------------------------------------- 6
    print("6. Stop, keep awake, next day")
    _ = await js(web, "window.__easywayNative.keepAwake(true); window.__easywayNative.keepAwake(false); window.__easywayNative.stopRecording(); undefined")
    check(await waitUntil(3) { !store.recording }, "stopRecording reaches the app")
    check(recordingCalls == [true, false], "the app is told to stop background GPS")
    check(Array(awakeCalls.suffix(2)) == [true, false] && !awakeCalls.dropLast(2).contains(true), "keepAwake(true) and keepAwake(false) reach the app (\(awakeCalls))")
    bridge.receive([fix(tLive + 5000, 42.82, 140.77)])
    check(store.samples.count == total + 2, "positions after stop are not saved")
    check(await waitUntil(3) { await jsText(web, "String(window.__easywayNative.recording)") == "false" }, "the page sees recording = false")
    _ = await js(web, "window.__easywayNative.startRecording(); undefined")
    check(await waitUntil(3) { store.recording }, "a new recording starts")
    check(store.samples.isEmpty, "and yesterday's positions, already taken by the page, are cleared")
    check(!store.stopIfStale(now: nowMs()), "a recording from today is left alone at launch")
    check(store.stopIfStale(now: nowMs() + 13 * 3600 * 1000) && !store.recording, "a recording left on for more than 12 hours with no new positions is ended at launch")
    _ = await js(web, "window.__easywayNative.stopRecording(); undefined")
    await pause(0.3)

    // ---------------------------------------------------------------- 7
    if let liveAddress, let liveURL = URL(string: liveAddress) {
        print("7. The live page (\(liveAddress))")
        source = "live"
        bridge.refreshUserScript()
        nav.failure = nil
        commits = nav.commits
        web.load(URLRequest(url: liveURL, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 20))
        let ok = await waitLoaded(web, nav, from: commits)
        if ok && nav.failure == nil {
            let live = await jsText(web, """
            JSON.stringify({ isNative: !!(window.__easywayNative && window.__easywayNative.isNative), source: window.__easywayNative && window.__easywayNative.source,
              origin: location.origin, secure: window.isSecureContext, subtle: !!(window.crypto && crypto.subtle),
              serviceWorker: 'serviceWorker' in navigator, wakeLock: !!navigator.wakeLock,
              geoIsOurs: String(navigator.geolocation && navigator.geolocation.watchPosition).indexOf('[native code]') < 0 })
            """)
            info("live page facts: \(live)")
            check(live.contains("\"isNative\":true") && live.contains("\"source\":\"live\""), "the bridge is in the live page too")
            check(live.contains("\"geoIsOurs\":true"), "and geolocation is the app's version there")
            await pause(3)
            await snapshot(web, "mac-webkit-live-page.png")
        } else {
            info("could not reach the live page from here (\(nav.failure ?? "timed out")); skipped")
        }
    }
    window.orderOut(nil)
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
Task { @MainActor in
    await run()
    print("\(passed) passed, \(failed) failed")
    exit(failed == 0 ? 0 : 1)
}
app.run()
