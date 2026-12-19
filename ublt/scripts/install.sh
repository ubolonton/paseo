#!/usr/bin/env bash
# Installs the workspace dependencies without the downloads that only the desktop app and local
# speech use. CI and `mise run ublt:install` both run it.
set -euo pipefail
cd "$(dirname "$0")/../.."
export ELECTRON_SKIP_BINARY_DOWNLOAD=1
export ONNXRUNTIME_NODE_INSTALL=skip
npm ci --no-audit --no-fund
