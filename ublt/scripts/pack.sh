#!/usr/bin/env bash
# Packs the daemon's npm workspaces that the fork changed, plus cli, into OUT_DIR and writes
# SHA256SUMS. The server tarball has no web UI: the fleet serves upstream's web UI of the same version.
#
# Usage: ublt/scripts/pack.sh OUT_DIR [VERSION]
#
# A workspace is packed only when the fork changed files under packages/<name>/ since the upstream
# base tag. cli is always packed: it is the entry point that users install. npm takes the other
# @getpaseo/* packages from the npm registry at the exact pinned upstream version, which is the same
# code.
#
# VERSION (such as 0.22.0+ublt.1) goes into the packed workspaces. Build metadata keeps the internal
# "0.22.0" pins and the plugin requirement checks satisfied. Stamping edits their package.json, so
# it needs a clean tree.
set -euo pipefail

out=$(realpath -m "$1")
version=${2:-}
cd "$(dirname "$0")/../.."

base=$(ublt/scripts/base-tag.sh)

# Dependency order. Same list as docker/base/Dockerfile.
all=(highlight relay protocol client plugin server cli)
packages=()
for p in "${all[@]}"; do
    if [[ $p == cli ]] || ! git diff --quiet "$base" HEAD -- "packages/$p"; then
        packages+=("$p")
    fi
done
echo "pack.sh: base $base, packing: ${packages[*]}" >&2

if [[ -n $version ]]; then
    if ! git diff --quiet; then
        echo "pack.sh: stamping a version needs a clean tree" >&2
        exit 1
    fi
    ws=()
    for p in "${packages[@]}"; do ws+=(-w "@getpaseo/$p"); done
    npm pkg set version="$version" "${ws[@]}"
fi

# The packed workspaces build against the dist of the ones that are not packed.
npm run build:server-deps

mkdir -p "$out"
for p in "${packages[@]}"; do
    if [[ $p == server ]]; then
        # The server's prepack also builds the web UI, which takes minutes. Run only its first step.
        # build:clean deletes dist, so no web UI from an earlier build gets into the tarball.
        npm run build:clean -w @getpaseo/server
        npm pack -w @getpaseo/server --ignore-scripts --pack-destination "$out"
    else
        npm pack -w "@getpaseo/$p" --pack-destination "$out"
    fi
done
(cd "$out" && sha256sum -- *.tgz >SHA256SUMS)
