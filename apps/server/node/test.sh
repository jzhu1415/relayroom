#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
root=$PWD
tmp=$(mktemp -d)
unzip -q dist/botkeep.zip -d "$tmp"
cd "$tmp"
"$root/node_modules/.bin/tsx" "$root/node/integration.mjs"
SERVER_PORT=18946 ALLOW_EMPTY=1 DATA_DIR="$tmp/local" RELAYROOM_ADMIN_TOKEN=local-test-only node --max-old-space-size=256 server.cjs &
pid=$!
trap 'kill "$pid" 2>/dev/null || true' EXIT
sleep 1
kill -0 "$pid"
node --test "$root/tests/files.local.mjs"
grep VmHWM /proc/$pid/status
