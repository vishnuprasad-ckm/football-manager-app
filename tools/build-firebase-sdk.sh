#!/bin/sh
# Rebuilds app/src/main/assets/firebase-sdk.js from the official Firebase npm package.
# Needs Node.js. Run from the project folder:  sh tools/build-firebase-sdk.sh
set -e
cd "$(dirname "$0")"
npm install --no-save --ignore-scripts firebase@13.4.0 esbuild@0.28.2
npx esbuild firebase-entry.js --bundle --minify --format=iife --global-name=FirebaseSDK --target=chrome90,safari16 \
  --legal-comments=eof --outfile=../app/src/main/assets/firebase-sdk.js
echo "Done: app/src/main/assets/firebase-sdk.js"
