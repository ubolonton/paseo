#!/usr/bin/env bash
# Disables every workflow of the origin repo except the fork's own (ublt-*). Idempotent.
# Needs a gh token with "Actions: read and write" on the origin repo.
set -euo pipefail
cd "$(dirname "$0")/../.."

repo=$(git remote get-url origin | sed -E 's#^(git@github\.com:|https://github\.com/)##; s#\.git$##')

gh api "repos/$repo/actions/workflows" --paginate --jq '.workflows[] | "\(.state) \(.path)"' |
    while read -r state path; do
        file=$(basename "$path")
        if [[ $file == ublt-* ]]; then
            echo "keep     $file ($state)"
        elif [[ $state == active ]]; then
            gh api -X PUT "repos/$repo/actions/workflows/$file/disable" >/dev/null
            echo "disabled $file"
        else
            echo "skip     $file ($state)"
        fi
    done
