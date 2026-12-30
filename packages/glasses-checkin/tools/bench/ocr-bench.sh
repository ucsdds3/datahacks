#!/usr/bin/env bash
# The OCR benchmark runs under Node: Tesseract.js's worker doesn't start under Bun's worker threads.
# Usage (in packages/glasses-checkin): tools/bench/ocr-bench.sh [scenes per distance]
set -euo pipefail
cd "$(dirname "$0")/../.."
bun build tools/bench/ocr-bench.ts --target=node --outdir .bench --external tesseract.js --external @napi-rs/canvas >/dev/null
node .bench/ocr-bench.js "$@"
