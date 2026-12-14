import Foundation

/// One position, in the same shape the web app uses everywhere:
/// `{ t (ms), lat, lon, acc (m), alt (m or null), speed (m/s or null) }`.
struct Sample: Equatable {
    var t: Int64
    var lat: Double
    var lon: Double
    var acc: Double
    var alt: Double?
    var speed: Double?

    /// Compact JSON text, used for the file (one per line) and for handing to the page.
    var jsonText: String {
        func opt(_ v: Double?, _ digits: Int) -> String {
            guard let v, v.isFinite else { return "null" }
            return String(format: "%.\(digits)f", v)
        }
        return "{\"t\":\(t),\"lat\":\(String(format: "%.6f", lat)),\"lon\":\(String(format: "%.6f", lon)),"
            + "\"acc\":\(String(format: "%.1f", acc)),\"alt\":\(opt(alt, 1)),\"speed\":\(opt(speed, 2))}"
    }

    init(t: Int64, lat: Double, lon: Double, acc: Double, alt: Double?, speed: Double?) {
        self.t = t; self.lat = lat; self.lon = lon; self.acc = acc; self.alt = alt; self.speed = speed
    }

    init?(line: Substring) {
        guard let data = line.data(using: .utf8),
              let o = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let t = (o["t"] as? NSNumber)?.int64Value,
              let lat = (o["lat"] as? NSNumber)?.doubleValue,
              let lon = (o["lon"] as? NSNumber)?.doubleValue else { return nil }
        self.t = t
        self.lat = lat
        self.lon = lon
        self.acc = (o["acc"] as? NSNumber)?.doubleValue ?? 0
        self.alt = (o["alt"] as? NSNumber)?.doubleValue
        self.speed = (o["speed"] as? NSNumber)?.doubleValue
    }
}

/// Keeps every position of the ski day, in memory and in a small file, so that
/// nothing is lost while the page is asleep or if the app is closed by surprise.
///
/// - `samples.jsonl`: one position per line, added as it arrives.
/// - `state.json`: is a recording on, when it started, and how far the page has caught up.
///
/// Use from the main thread only.
final class SampleStore {
    private(set) var samples: [Sample] = []
    private(set) var recording = false
    private(set) var startedAt: Int64 = 0
    /// The page has taken every sample up to and including this time.
    private(set) var ackedT: Int64 = 0

    static let maxSamples = 250_000

    private let directory: URL
    private var samplesURL: URL { directory.appendingPathComponent("samples.jsonl") }
    private var stateURL: URL { directory.appendingPathComponent("state.json") }
    private var handle: FileHandle?
    private var stateDirty = false
    private var lastStateSave = Date.distantPast

    init(directory: URL) {
        self.directory = directory
        try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        load()
    }

    deinit { try? handle?.close() }

    var lastT: Int64 { samples.last?.t ?? 0 }

    private var firstPendingIndex: Int {
        var lo = 0, hi = samples.count
        while lo < hi {
            let mid = (lo + hi) / 2
            if samples[mid].t <= ackedT { lo = mid + 1 } else { hi = mid }
        }
        return lo
    }

    var pendingCount: Int { samples.count - firstPendingIndex }

    /// The oldest samples the page has not taken yet.
    func pending(limit: Int) -> [Sample] {
        let from = firstPendingIndex
        let to = min(samples.count, from + max(0, limit))
        return Array(samples[from..<to])
    }

    /// Starts a new recording. Returns false when one is already on (nothing changes then).
    @discardableResult
    func start(now: Int64) -> Bool {
        if recording { return false }
        // A new day: forget what the page already has. Anything it has not taken yet stays.
        let keep = Array(samples[firstPendingIndex...])
        samples = keep
        rewriteFile()
        recording = true
        startedAt = now
        saveState(force: true)
        return true
    }

    @discardableResult
    func stop() -> Bool {
        guard recording else { return false }
        recording = false
        sync()
        saveState(force: true)
        return true
    }

    /// A recording left on from another day (the app was closed before "stop") is ended.
    /// Its positions stay here until the page takes them. Returns true if it ended one.
    @discardableResult
    func stopIfStale(now: Int64, maxAgeMs: Int64 = 12 * 3600 * 1000) -> Bool {
        guard recording, now - max(startedAt, lastT) > maxAgeMs else { return false }
        return stop()
    }

    /// Adds one position. Only while recording, and only if it is newer than the last one.
    @discardableResult
    func add(_ s: Sample) -> Bool {
        guard recording, s.t >= startedAt, s.t > lastT,
              s.lat.isFinite, s.lon.isFinite, s.acc.isFinite else { return false }
        samples.append(s)
        appendLine(s.jsonText)
        if samples.count > Self.maxSamples {
            samples.removeFirst(samples.count - Self.maxSamples)
        }
        return true
    }

    func ack(upTo t: Int64) {
        let capped = min(t, lastT)
        guard capped > ackedT else { return }
        ackedT = capped
        stateDirty = true
        saveState(force: false)
    }

    /// The page lost its copy: offer everything again.
    func rewind() {
        ackedT = 0
        saveState(force: true)
    }

    /// Makes sure everything is on disk (called when the app goes to the background).
    func sync() {
        try? handle?.synchronize()
        if stateDirty { saveState(force: true) }
    }

    // MARK: - Files

    private func load() {
        if let data = try? Data(contentsOf: stateURL),
           let o = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] {
            recording = (o["recording"] as? Bool) ?? false
            startedAt = (o["startedAt"] as? NSNumber)?.int64Value ?? 0
            ackedT = (o["ackedT"] as? NSNumber)?.int64Value ?? 0
        }
        guard let text = try? String(contentsOf: samplesURL, encoding: .utf8) else { return }
        var out: [Sample] = []
        var last: Int64 = 0
        for line in text.split(separator: "\n") {
            // A half-written last line (the app was closed mid-write) is skipped.
            guard let s = Sample(line: line), s.t > last else { continue }
            out.append(s)
            last = s.t
        }
        samples = out
    }

    private func saveState(force: Bool) {
        if !force && Date().timeIntervalSince(lastStateSave) < 5 { return }
        let o: [String: Any] = ["recording": recording, "startedAt": startedAt, "ackedT": ackedT]
        if let data = try? JSONSerialization.data(withJSONObject: o) {
            try? data.write(to: stateURL, options: .atomic)
        }
        stateDirty = false
        lastStateSave = Date()
    }

    private func appendLine(_ line: String) {
        if handle == nil {
            if !FileManager.default.fileExists(atPath: samplesURL.path) {
                FileManager.default.createFile(atPath: samplesURL.path, contents: nil)
            }
            handle = try? FileHandle(forWritingTo: samplesURL)
            _ = try? handle?.seekToEnd()
        }
        guard let handle, let data = (line + "\n").data(using: .utf8) else { return }
        try? handle.write(contentsOf: data)
    }

    private func rewriteFile() {
        try? handle?.close()
        handle = nil
        let text = samples.map { $0.jsonText + "\n" }.joined()
        try? Data(text.utf8).write(to: samplesURL, options: .atomic)
    }
}
