#!/bin/sh
# Builds and runs the Mac test of the app's bridge code. Nothing is installed; the test program
# is made in a temporary folder and removed afterwards.
#   sh tests/mac-harness/run.sh [folder for pictures] [live address, or - to skip]
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
ios="$(cd "$here/../.." && pwd)"
shots="${1:-$ios/../../build/shots/ios}"
live="${2:--}"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
[ -f "$ios/web/index.html" ] || sh "$ios/sync-web.sh"
xcrun --sdk macosx swiftc -swift-version 5 -O -o "$tmp/harness" \
  "$here/main.swift" "$ios/EasyWay/SampleStore.swift" "$ios/EasyWay/WebBridge.swift" "$ios/EasyWay/LocalSchemeHandler.swift"
"$tmp/harness" "$ios" "$shots" "$live"
