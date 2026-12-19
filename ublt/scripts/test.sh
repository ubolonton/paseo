#!/usr/bin/env bash
# Runs server vitest without the PASEO_* variables of the calling shell. An agent that a Paseo daemon
# runs inherits the daemon's settings (password, listen address, home), and test daemons read them.
#
# Usage: ublt/scripts/test.sh [vitest args...]
set -euo pipefail
cd "$(dirname "$0")/../../packages/server"
mapfile -t vars < <(compgen -e | grep '^PASEO_' || true)
exec env "${vars[@]/#/--unset=}" npx vitest run "$@"
