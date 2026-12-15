#!/usr/bin/env bash
# Builds the web version into web/dist from the same app files as the Android app.
# Cloudflare Pages runs this on every push to main:  build command "bash web/build.sh", output "web/dist".
set -euo pipefail
cd "$(dirname "$0")/.."
A=app/src/main/assets
OUT=web/dist
rm -rf "$OUT"; mkdir -p "$OUT/icons"

API=$(tr -d '\n' < "$A/config.json" | sed -n 's/.*"apiUrl"[[:space:]]*:[[:space:]]*"\(https:\/\/[A-Za-z0-9.-]*\)\/*".*/\1/p')
[ -n "$API" ] || { echo "apiUrl in $A/config.json must be an https:// address"; exit 1; }
BUILD="${CF_PAGES_COMMIT_SHA:-$(git rev-parse HEAD 2>/dev/null || date +%s)}"; BUILD="${BUILD:0:12}"

cp "$A/app.js" "$A/firebase-sdk.js" "$A/config.json" "$A/logo.webp" "$OUT/"
cp web/icons/*.png "$OUT/icons/"
cp web/manifest.webmanifest "$OUT/"
sed "s#__API_ORIGIN__#$API#" web/_headers > "$OUT/_headers"
sed "s#__BUILD__#$BUILD#g" web/sw.js > "$OUT/sw.js"

# The page itself, plus what a Home Screen web app needs (the Android app doesn't use these tags).
HEAD='<meta name="kickoff-web" content="1">\
<link rel="manifest" href="/manifest.webmanifest">\
<link rel="icon" type="image/png" href="/icons/icon-192.png">\
<link rel="apple-touch-icon" href="/icons/apple-touch-icon.png">\
<meta name="apple-mobile-web-app-capable" content="yes">\
<meta name="mobile-web-app-capable" content="yes">\
<meta name="apple-mobile-web-app-title" content="KickOff">\
<meta name="apple-mobile-web-app-status-bar-style" content="black">\
</head>'
# The web version may run its own service worker and Home Screen manifest (the Android app may not).
sed -e "s#</head>#$HEAD#" -e "s#worker-src 'none';#worker-src 'self'; manifest-src 'self';#" "$A/index.html" > "$OUT/index.html"
grep -q 'name="kickoff-web"' "$OUT/index.html" || { echo "could not add the web app tags to index.html"; exit 1; }
grep -q "worker-src 'self'; manifest-src 'self'" "$OUT/index.html" || { echo "could not allow the service worker in index.html"; exit 1; }
grep -q '"vapidKey"' "$A/config.json" || echo "Note: config.json has no web.vapidKey, so web notifications are off (see WEB.md, step 1)."
echo "Web version $BUILD built in $OUT (API $API)"
