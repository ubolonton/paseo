# ublt fork

This repo is the ublt home lab's fork of Paseo. It ships only the daemon. The web UI, desktop and
mobile apps stay upstream. A change to client code must also make the release ship the fork's web
UI. Requirements and operator docs live in the home-lab repo (`docs/reference/paseo-fork.org`). An agent there usually starts you with a task.

- Work on branch `ublt`. `main` mirrors `upstream/main`: never commit to it. Do not push or tag. The
  operator does.
- Give every commit the trailer `X-Fork-Change: <id>`. A new id adds its row to `ublt/changes.md`. A
  change that operators notice adds `ublt/features/<id>.md`.
- Put fork code in new files. Keep edits to upstream files small: each edited line can conflict on
  every rebase.
- Use the `ublt:*` mise tasks, not the root npm scripts, which build every app. Run `ublt:build`
  after an install or a rebase, because the typecheck needs it.
- Give each env var that only the fork reads the prefix `PASEO_UBLT_`. `child-env-hygiene` removes
  them from child environments by this prefix.
- Own Paseo plugins are builtins in `plugins/`, with no new npm dependencies.
- To rebase onto a new upstream release, use the `ublt-rebase` skill.
- When you finish, report the commits (`mise run ublt:changes`) and the test results.
