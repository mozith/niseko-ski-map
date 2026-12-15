# Easy Way as an iPhone app

**Only needed for one thing: recording a ski day with the phone locked in your pocket. Everything else works in Safari.**

The app is the same map, wrapped so it can keep reading GPS while the screen is off. It opens the live page when there is signal, and a copy packed inside the app when there is none.

## What it costs
- **Free way:** your own Apple ID and a cable. The app stops opening after **7 days**; plug in and install again to reset it. Fine for one trip.
- **Paid way:** Apple Developer Program, **US$99 a year**. Installs last a year, and family members can get it by a TestFlight link without a cable.

## Install the free way (about 10 minutes)
1. **Plug in:** connect the iPhone to this Mac with a cable. Unlock it and tap **Trust** if it asks.
2. **Developer mode:** on the iPhone, Settings, Privacy & Security, **Developer Mode**, on. The phone restarts; tap **Turn On** after.
3. **Open the project:** double-click `EasyWay.xcodeproj` in this folder. Xcode opens.
4. **Sign in:** in **Xcode → Settings → Accounts**, add your Apple ID. Close Settings to return to the project window.
5. **Pick your team:** if the project window is missing, open `EasyWay.xcodeproj` again. Press **⌘1** to show the project navigator. Click the blue **EasyWay** project icon, then select **EasyWay** under **Targets**. Open **Signing & Capabilities**, turn on **Automatically manage signing**, and choose your **Personal Team**.
6. **If Xcode says the bundle ID is unavailable:** change **Bundle Identifier** from `app.easyway.niseko` to something unique, for example `app.easyway.niseko.yourname`.
7. **Choose the phone:** at the top of the Xcode window, click the device name and pick your iPhone.
8. **Install:** press the **Play** button (or Cmd R). The first time takes a few minutes.
9. **Trust yourself on the phone:** if the phone says "Untrusted Developer", go to Settings, General, **VPN & Device Management**, tap your Apple ID, **Trust**.
10. **Allow location:** open Easy Way. Allow location, then later choose **Always Allow** when it asks, so it can record in your pocket.

## Using it
- **Recording:** start on the Record tab as usual. You can lock the phone; the blue location arrow at the top of the screen shows it is still recording.
- **Battery:** recording all day uses roughly as much as a GPS sports watch app would. Cold drains it faster; keep the phone in an inside pocket.
- **Updates:** the map updates by itself from the live page. Re-install only when the 7 days run out.

## For whoever works on it next
- Swift, no outside packages. Folder `EasyWay/`. The page and the app talk through `EasyWay/bridge.js`; the contract is in `../ARCHITECTURE.md` and `../../build/status/ios-shell.md`.
- `sync-web.sh` copies `../docs` into `web/` at every build (the offline copy).
- Built and checked on 15 Dec 2026: `xcodebuild` for the simulator and for a real device (signing off) both succeed; the bridge test (`node tests/bridge.test.js`) passes 95 of 95. Not yet run on a real iPhone.
