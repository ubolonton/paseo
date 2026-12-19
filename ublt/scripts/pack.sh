#!/usr/bin/env bash
# Packs the daemon's npm workspaces into OUT_DIR and writes SHA256SUMS. The server tarball has no
# web UI: the fleet serves upstream's web UI of the same version.
#
# Usage: ublt/scripts/pack.sh OUT_DIR [VERSION]
#
# VERSION (such as 0.22.0+ublt.1) goes into @getpaseo/server and @getpaseo/cli. Build metadata keeps
# the internal "0.22.0" pins and the plugin requirement checks satisfied. Stamping edits their
# package.json, so it needs a clean tree.
set -euo pipefail

out=$(realpath -m "$1")
version=${2:-}
cd "$(dirname "$0")/../.."

# All of them get installed together. With the cli tarball alone, npm takes the others from the
# npm registry, which is upstream code. Dependency order: each prepack builds its own package
# against the dist of the ones before it. Same list as docker/base/Dockerfile.
packages=(highlight relay protocol client plugin server cli)

if [[ -n $version ]]; then
    if ! git diff --quiet; then
        echo "pack.sh: stamping a version needs a clean tree" >&2
        exit 1
    fi
    npm pkg set version="$version" -w @getpaseo/server -w @getpaseo/cli
fi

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
