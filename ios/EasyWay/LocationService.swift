import CoreLocation
import Foundation

extension Fix {
    init?(location l: CLLocation) {
        guard l.horizontalAccuracy >= 0, l.coordinate.latitude.isFinite, l.coordinate.longitude.isFinite else { return nil }
        self.init(
            t: Int64((l.timestamp.timeIntervalSince1970 * 1000).rounded()),
            lat: l.coordinate.latitude,
            lon: l.coordinate.longitude,
            acc: l.horizontalAccuracy,
            alt: l.verticalAccuracy > 0 ? l.altitude : nil,
            altAcc: l.verticalAccuracy > 0 ? l.verticalAccuracy : nil,
            heading: l.course >= 0 ? l.course : nil,
            speed: l.speed >= 0 ? l.speed : nil
        )
    }
}

/// The phone's GPS and compass.
///
/// Battery care, in one place (`apply`):
/// - GPS runs when a recording is on, or when the page shows the live dot and the app is on screen.
/// - In the background GPS runs only while recording.
/// - The compass runs only while the app is on screen.
///
/// Use from the main thread only.
final class LocationService: NSObject, CLLocationManagerDelegate {
    var onFixes: (([Fix]) -> Void)?
    var onHeading: ((_ degrees: Double, _ accuracy: Double) -> Void)?
    /// The owner said no to location, or it is switched off for this app.
    var onDenied: (() -> Void)?
    /// The permission changed (the owner answered the question, or changed it in Settings).
    var onAuthorizationChange: (() -> Void)?

    /// The page shows the live dot.
    var wantsLive = false { didSet { if wantsLive != oldValue { apply() } } }
    var wantsCompass = false { didSet { if wantsCompass != oldValue { apply() } } }
    /// A ski day is being recorded.
    var recording = false { didSet { if recording != oldValue { apply() } } }
    var inBackground = false { didSet { if inBackground != oldValue { apply() } } }

    private let manager = CLLocationManager()
    private var updating = false
    private var headingOn = false
    private var askedAlways = false

    override init() {
        super.init()
        manager.delegate = self
        manager.desiredAccuracy = kCLLocationAccuracyBest
        manager.distanceFilter = kCLDistanceFilterNone
        manager.activityType = .fitness
        manager.pausesLocationUpdatesAutomatically = false
        manager.showsBackgroundLocationIndicator = true
        manager.headingFilter = 1
    }

    /// 'notDetermined', 'whenInUse', 'always', 'denied' or 'restricted'.
    var permission: String {
        switch manager.authorizationStatus {
        case .notDetermined: return "notDetermined"
        case .restricted: return "restricted"
        case .denied: return "denied"
        case .authorizedWhenInUse: return "whenInUse"
        case .authorizedAlways: return "always"
        @unknown default: return "notDetermined"
        }
    }

    /// False when the owner chose "approximate" location.
    var precise: Bool { manager.accuracyAuthorization == .fullAccuracy }

    var isDenied: Bool {
        let s = manager.authorizationStatus
        return s == .denied || s == .restricted
    }

    func apply() {
        let status = manager.authorizationStatus
        let allowed = status == .authorizedWhenInUse || status == .authorizedAlways
        let needed = recording || (wantsLive && !inBackground)

        if needed && status == .notDetermined && !inBackground {
            // First the simple question ("While Using the App").
            manager.requestWhenInUseAuthorization()
        }

        if needed && allowed {
            // Needs the "location" background mode in Info.plist, which this app has.
            manager.allowsBackgroundLocationUpdates = recording
            if !updating {
                updating = true
                manager.startUpdatingLocation()
            }
            if recording && status == .authorizedWhenInUse && !askedAlways && !inBackground {
                // Then, the first time a day is recorded, ask for "Always".
                askedAlways = true
                manager.requestAlwaysAuthorization()
            }
        } else {
            if updating {
                updating = false
                manager.stopUpdatingLocation()
            }
            manager.allowsBackgroundLocationUpdates = false
        }

        let compass = wantsCompass && !inBackground && CLLocationManager.headingAvailable()
        if compass && !headingOn {
            headingOn = true
            manager.startUpdatingHeading()
        } else if !compass && headingOn {
            headingOn = false
            manager.stopUpdatingHeading()
        }
    }

    // MARK: - CLLocationManagerDelegate

    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        apply()
        onAuthorizationChange?()
    }

    func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        let fixes = locations.compactMap { Fix(location: $0) }
        if !fixes.isEmpty { onFixes?(fixes) }
    }

    func locationManager(_ manager: CLLocationManager, didUpdateHeading newHeading: CLHeading) {
        guard newHeading.headingAccuracy >= 0 else { return }
        let degrees = newHeading.trueHeading >= 0 ? newHeading.trueHeading : newHeading.magneticHeading
        onHeading?(degrees, newHeading.headingAccuracy)
    }

    func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        // "Not found yet" sorts itself out; only a refusal is worth telling the page.
        if (error as? CLError)?.code == .denied { onDenied?() }
    }

    func locationManagerShouldDisplayHeadingCalibration(_ manager: CLLocationManager) -> Bool {
        false
    }
}
