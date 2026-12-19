# Fork changes

For maintainers: what each `X-Fork-Change` id edits in upstream files, and what to check on a rebase.
What a change does for users is in its feature doc. `mise run ublt:changes` lists the commits.

| Id                     | Feature doc                                                          | Upstream files edited                                                                  |
| ---------------------- | -------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `fork-meta`            | none                                                                 | none                                                                                   |
| `no-self-update`       | [features/no-self-update.md](features/no-self-update.md)             | `websocket-server.ts`, `session/daemon/daemon-session.ts`, `daemon-client.e2e.test.ts` |
| `password-permissions` | [features/password-permissions.md](features/password-permissions.md) | `websocket-server.ts`                                                                  |
| `proxy-principals`     | [features/proxy-principals.md](features/proxy-principals.md)         | `websocket-server.ts`                                                                  |

Paths are under `packages/server/src/server/`. Fork code is in new files next to them, named after
the change.

## Rebase checks

### fork-meta

- `lefthook-local.yml` replaces the `typecheck` job of `lefthook.yml` by name. Check the name.
- `ublt/scripts/pack.sh` packs the same workspaces as `docker/base/Dockerfile`. Check the list.
- `ublt/scripts/pack.sh` runs the server's `prepack` without its web UI step. Check that `prepack`
  is still `build:clean` plus the web UI build.
- The release workflow reads the node version from `.tool-versions`.

### no-self-update

Upstream marks the `daemonSelfUpdate` server-info flag for removal (its `COMPAT` comment). If it is
gone, find what the app uses to show the update action.

### password-permissions

A new `SessionAuthMethod` that the password admits must go in `PASSWORD_AUTH_METHODS`.

### proxy-principals

The header is read in `attachSocket` and used in `admitPendingHello`. A new admission path that
skips them also skips the header. A new connection transport needs a decision on whether its peer
can be a proxy (`ProxyPeer`).
