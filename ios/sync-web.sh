#!/bin/sh
# Copies the web app (../docs) into ./web, the copy that is packed inside the iPhone app
# and shown when there is no network. Xcode runs this by itself at every build.
# To run it by hand:  sh sync-web.sh
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
src="$here/../docs"
dst="$here/web"

if [ ! -f "$src/index.html" ]; then
  if [ -f "$dst/index.html" ]; then
    echo "warning: $src not found. Keeping the copy already in $dst."
    exit 0
  fi
  echo "error: $src/index.html not found, and there is no earlier copy in $dst. The app needs the web app folder (docs) next to the ios folder."
  exit 1
fi

mkdir -p "$dst"
# Older versions of the page (classic, v2) and notes are left out to keep the app small.
/usr/bin/rsync -a --delete \
  --exclude '.DS_Store' --exclude '.git*' --exclude '*.md' \
  --exclude '/classic/' --exclude '/v2/' \
  "$src/" "$dst/"
echo "Copied the web app into $dst ($(find "$dst" -type f | wc -l | tr -d ' ') files)."
