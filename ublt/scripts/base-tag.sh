#!/usr/bin/env bash
# Prints the upstream base tag of REV (default HEAD): the newest stable upstream tag that it contains.
# Excludes upstream prereleases (v1.2.3-beta.1) and the fork's own release tags (v1.2.3+ublt.4).
# Older fork tags (ublt-v1.2.3-4) do not match the pattern.
#
# Usage: ublt/scripts/base-tag.sh [REV]
set -euo pipefail
git describe --tags --abbrev=0 --match 'v[0-9]*.[0-9]*.[0-9]*' --exclude '*-*' --exclude '*+*' "${1:-HEAD}"
