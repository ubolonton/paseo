# Fork changes

For maintainers: what each `X-Fork-Change` id edits in upstream files, and what to check on a rebase.
What a change does for users is in its feature doc. `mise run ublt:changes` lists the commits.
Problems in upstream Paseo itself are in [upstream-gaps.md](upstream-gaps.md).

| Id                          | Feature doc                                                                    | Upstream files edited                                                                                       |
| --------------------------- | ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------- |
| `fork-meta`                 | none                                                                           | none                                                                                                        |
| `no-self-update`            | [features/no-self-update.md](features/no-self-update.md)                       | `websocket-server.ts`, `session/daemon/daemon-session.ts`, `daemon-client.e2e.test.ts`                      |
| `tailnet-accounts`          | [features/tailnet-accounts.md](features/tailnet-accounts.md)                   | `websocket-server.ts`                                                                                       |
| `plugin-permissions`        | [features/plugin-permissions.md](features/plugin-permissions.md)               | `plugins/plugin-process-protocol.ts`, `plugins/plugin-access.e2e.test.ts`                                   |
| `default-agent-profile`     | [features/default-agent-profile.md](features/default-agent-profile.md)         | `plugins/builtin/index.ts`                                                                                  |
| `claude-ai-title`           | [features/claude-ai-title.md](features/claude-ai-title.md)                     | `bootstrap.ts`, `agent/providers/claude/agent.ts`, `agent/agent-sdk-types.ts`, `agent/provider-registry.ts` |
| `child-env-hygiene`         | [features/child-env-hygiene.md](features/child-env-hygiene.md)                 | `paseo-env.ts`, `agent/providers/omp/agent.ts`, `config-environment.ts`                                     |
| `connected-host-auth-retry` | [features/connected-host-auth-retry.md](features/connected-host-auth-retry.md) | `connected-hosts/index.ts`, `connected-hosts/hosts.e2e.test.ts`, `websocket-server.ts`                      |
| `host-link-device-key`      | [features/host-link-device-key.md](features/host-link-device-key.md)           | `connected-hosts/index.ts`                                                                                  |

Paths are under `packages/server/src/server/`. Fork code is in new files next to them, named after
the change.

## Rebase checks

### fork-meta

- `lefthook-local.yml` replaces the `typecheck` job of `lefthook.yml` by name. Check the name.
- `ublt/scripts/pack.sh` lists the same workspaces as `docker/base/Dockerfile`. Check the list. It
  packs only the workspaces that the fork changed, plus `cli`. A change that edits a new workspace
  adds its tarball to the release.
- `ublt/scripts/pack.sh` runs `build:server-deps` so that the packed workspaces build against the
  others. Check that it still builds every workspace dependency of `server` and `cli`.
- `ublt/scripts/pack.sh` runs the server's `prepack` without its web UI step. Check that `prepack`
  is still `build:clean` plus the web UI build.
- The release workflow reads the node version from `.tool-versions`.
- Release tags are `v<upstream>+ublt.<n>` (older: `ublt-v<upstream>-<n>`). They match upstream's `v*`
  tag triggers, so upstream workflows must stay disabled (`mise run ublt:disable-upstream-workflows`).
  A new upstream workflow arrives active. `ublt/scripts/base-tag.sh` excludes the fork tags.

### no-self-update

Upstream marks the `daemonSelfUpdate` server-info flag for removal (its `COMPAT` comment). If it is
gone, find what the app uses to show the update action.

### tailnet-accounts

Code: `tailnet-accounts.ts` (file, accounts, binding step) and `tailnet-proxy.ts` (headers, whois
trust). `websocket-server.ts` builds `TailnetAccounts` after the `AccessService`, reads the headers
in `attachSocket`, and hands the answer of `AccessService.resolveHello` to
`TailnetAccounts.answerHello` in `answerHello`. Check:

- `fallsThroughToBinding` knows upstream's "nobody matched" answers by reason (`auth_required`,
  `password_required`) and auth method (not `plugin` or `invite`), and the open-mode Owner
  admission by `unprotected`. A new upstream refusal or admission in `decideHello` needs a decision.
- The binding admission has no `provenDevice`. Upstream enrolls a session's proven key in
  `AccessService.callerDeviceEnrollment`. A new enrollment path that reads something else, such as
  the challenge proof, needs a check that binding sessions cannot reach it.
- Upstream's account list does not show the external key, so the accounts are found by the
  `ublt.principal` metadata. If upstream lists accounts by external provider, use that.
- A new connection transport needs a decision on whether its peer can be a proxy (`ProxyPeer`).

### plugin-permissions

Upstream gates the catalog on `daemon.read` and checks each plugin RPC and subscription against the
permissions it declares (`defineRpc` `permissions`). The fork changes only the default for one that
declares none: `DEFAULT_PLUGIN_RPC_PERMISSIONS` in `plugins/plugin-process-protocol.ts`. Check:

- The `plugin.catalog.get.*` rows still admit `daemon.read`. If upstream narrows them, restore the
  fork row.
- A new place that falls back to `daemon.manage` for an undeclared RPC must use the constant.
- `plugin-access.e2e.test.ts` expects Alice (`workspace.write`) to call the undeclared
  `privileged-default` RPC, with no `access.denied.after` entry for it, and to get `handler_error`,
  not `access_denied`, for an unknown RPC. If upstream edits that step, keep these.
- If upstream changes the default to a non-management permission, drop this change.

### default-agent-profile

The plugin is in `plugins/default-agent-profile/`. It depends on the app's composer item contract
(`public-docs/reference/plugins.md`, "Composer items"). Check:

- `useAgentFormState` still resets the form from saved preferences in a parent effect on a host
  change. The item waits one task for it.
- `setProvider` on a draft still rejects while the provider is not selectable, and the form still
  keeps a user-set field when it resolves (`userModified`).
- Composer items still mount on a phone only in the overflow sheet. If upstream mounts them always,
  remove the limitation from the feature doc.

### claude-ai-title

The code is in `agent/providers/claude/claude-ai-title.ts`. `bootstrap.ts` installs it after the
`AgentManager`. `ClaudeAgentSession.resolveTranscriptPath` in `agent.ts` gives it the transcript.
The method is an optional `AgentSession` member in `agent-sdk-types.ts`, because live agents hold
the `wrapSessionProvider` object of `provider-registry.ts`, which forwards only `AgentSession`
members. Check:

- Upstream still names agents from the first prompt with `resolveCreateAgentTitles`. If upstream
  starts to record whether a title is explicit, use that and remove the title comparison.
- If upstream adopts `ai-title` or a live `/rename` itself, drop this change.
- Claude Code still writes `ai-title` and `custom-title` records after each turn, and no `ai-title`
  after a `/rename`. Check a fresh transcript.
- `turn_completed` is still an `agent_stream` event of `AgentManager.subscribe`, and
  `AgentManager.setTitle` still persists and emits the title to clients.

### child-env-hygiene

`DAEMON_SETTING_ENV_KEYS` moved verbatim from `config-environment.ts` to the new file
`daemon-setting-env-keys.ts`, which has no imports. `config-environment.ts` imports and re-exports
it. `child-env-hygiene.ts` imports the new file: importing `config-environment.ts` makes the cycle
`paseo-env.ts` → `child-env-hygiene.ts` → `config-environment.ts` → `paseo-env.ts`, and puts
`config-environment.ts` in the app's typecheck, which rejects it. Fork settings go by their
`PASEO_UBLT_` prefix.
`paseo-env.ts` removes them from the base env in `buildExternalProcessEnv`, before the overlays,
so an overlay can set a key again.
`buildSelfNodeCommand` passes a given `baseEnv` as an overlay, so the Claude self-node launch keeps
such a key. The OMP MCP bridge env uses `createProviderEnv`, as the OpenCode one. Check:

- When upstream edits the list in `config-environment.ts`, move the edit into
  `daemon-setting-env-keys.ts`. If upstream adds `PASEO_SERVER_ID` to the list, remove `UPSTREAM_UNLISTED_SETTING_ENV_KEYS`.
- If upstream strips the settings itself, drop this change.
- Find new child spawns that skip the builders with
  `rg 'process\.env' packages/server/src -g '!*.test.ts'`. Plugin servers, the plugin compiler,
  the speech worker and the process launcher helper are internal and still inherit everything.
- The CLI in an agent still reaches the local daemon by `PASEO_HOME` and the owner socket, with no
  `PASEO_PASSWORD` (`packages/cli/src/utils/client.ts`, `connectSelectedDaemon`).

### connected-host-auth-retry

The retry is in `connected-hosts/index.ts`: `authentication_failed` left `terminalFailures`, the
disconnect listener schedules `scheduleAcceptanceRetry` instead of `setReconnectEnabled(false)`, and
the retry timer sets the row to `connecting`, because the new client's listener ignores a row in
`error`. Log helpers are in `connected-hosts/connected-host-auth-retry.ts` and
`connection-rejection-log.ts`. `websocket-server.ts` calls them in `verifyClient`, `rejectHello`
and `closeThrottledHello`, and logs the eviction in `evictSessionsAfterPasswordChange`. A password
on open is checked at the hello, so it goes through `rejectHello`. The upstream test "old capabilities fail ... authentication
errors recover ..." expects `nextRetryAt` to be set. Check:

- A new terminal failure code from upstream: decide if it is transient.
- A new hello rejection path or auth close in `websocket-server.ts` that skips `rejectHello`.
  `rejectTunnelHello` does, but serves network tunnels, not host links.
- If upstream retries authentication failures itself, drop this change.

### host-link-device-key

The code is in `connected-hosts/host-link-device-key.ts`. `ConnectedHosts.start` spreads
`hostLinkDeviceAuth` into the options of `createHostClient`, and `dropRedeemedInvite` removes the
invite from the saved connection. Check:

- The key directory name starts with `hosts.json.`, which `daemon-state-guard.ts` refuses to every
  client (`SECRET_TOP_LEVEL_PREFIXES`). If upstream renames that prefix, rename the directory.
- `createHostClient` still takes the invite from a `socket` connection, and the client still calls
  `onInviteConsumed` once the destination redeems it.
- If upstream gives links a key store, drop this change.
