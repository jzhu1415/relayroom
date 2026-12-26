#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
mkdir -p dist
stage=$(mktemp -d dist/stage.XXXXXXXX)
pnpm exec esbuild node/server.mjs --bundle --platform=node --target=node22 --format=cjs --alias:cloudflare:workers=./node/worker-shim.mjs --outfile="$stage/server.cjs"
mkdir "$stage/public"
cp -R ../web/dist/assets ../web/dist/avatars ../web/dist/*.svg ../web/dist/index.html "$stage/public/"
cp -R migrations "$stage/"
cp node/storage.mjs node/transfer.mjs "$stage/"
echo '{"private":true,"scripts":{"start":"node --max-old-space-size=256 server.cjs"},"engines":{"node":">=22.18"}}' > "$stage/package.json"
(cd "$stage"; zip -qr ../"$(basename "$stage")".zip .)
mv "$stage.zip" dist/botkeep.zip
echo "Bundle $stage and dist/botkeep.zip"
