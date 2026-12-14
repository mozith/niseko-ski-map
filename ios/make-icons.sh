#!/bin/sh
# Makes the app icon in every size the iPhone needs, from the web app's icon (../docs/icon-512.png).
# Uses sips, which is part of macOS. To run it by hand:  sh make-icons.sh
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
src="$here/../docs/icon-512.png"
out="$here/EasyWay/Assets.xcassets/AppIcon.appiconset"
mkdir -p "$out"
for px in 40 58 60 80 87 120 180 1024; do
  /usr/bin/sips -s format png -z "$px" "$px" "$src" --out "$out/icon-$px.png" >/dev/null
done
cat > "$out/Contents.json" <<'JSON'
{
  "images" : [
    { "idiom" : "iphone", "scale" : "2x", "size" : "20x20", "filename" : "icon-40.png" },
    { "idiom" : "iphone", "scale" : "3x", "size" : "20x20", "filename" : "icon-60.png" },
    { "idiom" : "iphone", "scale" : "2x", "size" : "29x29", "filename" : "icon-58.png" },
    { "idiom" : "iphone", "scale" : "3x", "size" : "29x29", "filename" : "icon-87.png" },
    { "idiom" : "iphone", "scale" : "2x", "size" : "40x40", "filename" : "icon-80.png" },
    { "idiom" : "iphone", "scale" : "3x", "size" : "40x40", "filename" : "icon-120.png" },
    { "idiom" : "iphone", "scale" : "2x", "size" : "60x60", "filename" : "icon-120.png" },
    { "idiom" : "iphone", "scale" : "3x", "size" : "60x60", "filename" : "icon-180.png" },
    { "idiom" : "ios-marketing", "scale" : "1x", "size" : "1024x1024", "filename" : "icon-1024.png" }
  ],
  "info" : { "author" : "xcode", "version" : 1 }
}
JSON
echo "Made the app icons in $out"
