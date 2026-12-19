---
name: ublt-rebase
description: Rebase the ublt branch onto a new upstream Paseo release tag, resolve conflicts, and verify. Use when asked to upgrade the fork, rebase onto a new Paseo version, or follow upstream.
---

# Rebase the fork onto an upstream release

`ublt/changes.md` lists the changes and what to check for each.

1. Fetch, and pick the new base. Use a stable release tag (`vX.Y.Z`, no `-beta`, no `-nightly`).

   ```sh
   git fetch upstream --tags
   git tag --sort=-creatordate | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' | head -3
   ```

2. Find the current base: the newest stable upstream tag that `ublt` contains. The script excludes
   the fork's release tags (`v0.22.0+ublt.3`), which also match `v*`.

   ```sh
   ublt/scripts/base-tag.sh ublt
   ```

3. Rebase with conflict reuse on.

   ```sh
   git -c rerere.enabled=true rebase --onto <new> <old> ublt
   ```

   On a conflict, read the feature doc of the commit's `X-Fork-Change` id first (linked from
   `ublt/changes.md`). Keep the change's behavior. Keep the upstream code around it. If the change
   now edits other upstream files, update its row in `ublt/changes.md` in the same commit.

4. Check that each change survived. The trailers and commit count must match the old stack.

   ```sh
   git range-diff <old>..ORIG_HEAD <new>..ublt
   ```

5. Install, build and verify:

   ```sh
   mise run ublt:install && mise run ublt:build && mise run ublt:typecheck
   mise run ublt:test $(git diff --name-only --relative=packages/server <new>..ublt -- '*.test.ts')
   ```

6. Check the "Rebase checks" of each change in `ublt/changes.md` against the new upstream code.

7. Report: the old and new base, conflicts and how you resolved them, and test results. Do not
   push. The operator force-pushes `ublt`, pushes the tag `v<new>+ublt.1`, and runs
   `mise run ublt:disable-upstream-workflows`.
