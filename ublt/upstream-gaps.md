# Upstream gaps

Problems in upstream Paseo (missing features, misfeatures) that the fork works around or must leave.
Each entry feeds a later upstream proposal. Paths are at upstream `v0.22.0`.

## New Agent ignores agent profiles

- **Problem**: the New Agent form starts from the last provider settings used on the client. A
  choice such as `bypassPermissions` on one host carries to all hosts.
- **Cause**: the client keeps one preferences record for all hosts, in
  `@paseo:create-agent-preferences` (`packages/app/src/create-agent-preferences/storage.ts:9`). The
  record has no host key (`packages/app/src/create-agent-preferences/preferences.ts:65`).
- **Workaround**: none upstream.
- **Fix**: fork [default-agent-profile](features/default-agent-profile.md) (builtin plugin).
  Upstream proposal: a default profile in the form.

## Each client approves the same plugin once per host

- **Problem**: each client asks once per host before it runs a plugin's client code. The same
  builtin on N hosts asks N times on each client. Until the user approves, the plugin does nothing.
- **Cause**: the app keeps each decision per host and plugin id, in
  `@paseo:plugin-execution-approvals` (`packages/app/src/plugins/execution-approval/storage.ts:4`,
  `packages/app/src/plugins/execution-approval/store.ts:36`). It does not compare bundles.
- **Workaround**: Settings → General → "Run plugins without asking"
  (`packages/app/src/i18n/resources/en.ts:3175`). Set it once per client; it applies to all hosts
  (`storage.ts:5`). Risk: each connected host can then run plugin code in that client with no
  prompt.
- **Fix**: upstream only.

## Plugin approvals lose builtin plugins

- **Problem**: a builtin plugin with client code, such as
  [default-agent-profile](features/default-agent-profile.md), asks for approval again on each
  connect. It happens when the host has a configured plugin that does not run (for example, plugins
  are disabled on the host) and the client has a decision for it. Observed 2027-01-01 on a fleet
  host.
- **Cause** (paths at upstream `v0.23.0`): on each catalog refresh, a decided plugin id that is
  missing from the catalog makes the app call `listPlugins()`
  (`packages/app/src/plugins/catalog-sync-model.ts:128`). `pruneHostPlugins` then deletes every
  decision of the host that is not in that list (`packages/app/src/plugins/execution-approval/store.ts:299`).
  The server lists only `config.plugins`, not the builtins
  (`packages/server/src/server/plugins/index.ts:511`). So the prune deletes the builtins'
  decisions, and the stale decision that caused it stays missing from the catalog for the next
  refresh.
- **Workaround**: Settings → General → "Run plugins without asking", or remove the plugin that does
  not run from the host's config.
- **Fix**: upstream only. Include builtins in `listPlugins`, or make the prune keep builtin ids, or
  prune only ids that are in neither the catalog nor the list.

## Composer items render only on their own host

- **Problem**: a plugin must be on each host to change that host's New Agent form.
- **Cause**: the app shows composer items only from the composer's own host
  (`packages/app/src/plugins/composer-items/index.tsx:23`). The SDK reaches the New Agent form only
  from a composer item (`useComposer`, `packages/plugin/src/client/composer.tsx:93`). `useComposers`
  (`composer.tsx:135`) finds only running agents (`composer.tsx:103-109`). A theme or DOM change
  reaches all hosts, but cannot change the form's state.
- **Workaround**: install the plugin on each host.
- **Fix**: upstream opt-in for composer items from all hosts. It needs a change to the item filter,
  item host props (serving host and composer host), the approval prompt text, and a flag on
  `addComposerItem` (`packages/plugin/src/client/contracts.ts:397`). The fork cannot ship it: it
  ships no client.

## "Set up worktree scripts" notice cannot be turned off

- **Problem**: the sidebar shows "Set up worktree scripts" for each project without
  `worktree.setup`. A user must dismiss it on each client, host and project.
- **Cause**: the app shows it when `read_project_config` returns no `worktree.setup` commands
  (`packages/app/src/components/worktree-setup-callout-policy.ts:50`). The dismissal key holds the
  host and project (`worktree-setup-callout-policy.ts:57`), and the client keeps it. Plugins cannot
  hide it. A daemon override of the answer is not safe: the Project settings screen reads it with the
  same query key `["project-config", serverId, repoRoot]`
  (`packages/app/src/components/worktree-setup-callout-source.tsx:35`,
  `packages/app/src/screens/project-settings-screen.tsx:275`), and its save writes it back to
  `paseo.json` (`project-settings-screen.tsx:597`).
- **Workaround**: a real `worktree.setup` in each repo's `paseo.json`.
- **Fix**: upstream setting.

## Agent titles ignore Claude Code's `ai-title`

- **Problem**: an agent's title is the first line of its first prompt, cut at 60 characters.
- **Cause**: `packages/server/src/server/agent/create-agent-title.ts:4`. Claude Code's `ai-title` is
  ignored for live agents since upstream #1563
  (`packages/server/src/server/agent/providers/claude/agent.ts:2190`).
- **Workaround**: rename the agent.
- **Fix**: fork [claude-ai-title](features/claude-ai-title.md) (commit `facf505cb`, opt-in
  `PASEO_UBLT_CLAUDE_AI_TITLE`).

## Plugin UI and plugin RPC need `daemon.manage`

- **Problem**: a session without `daemon.manage` cannot load plugin client parts or call plugin RPC.
- **Cause**: `packages/server/src/server/authorization/operation-permissions.ts:167`, `:177-178`.
- **Workaround**: give the session `daemon.manage`.
- **Fix**: fork [plugin-permissions](features/plugin-permissions.md).

## Children inherit the daemon's settings, password included

- **Problem**: each agent, terminal, workspace script and command gets the daemon's settings in its
  environment, `PASEO_PASSWORD` included. A daemon configured by a systemd `EnvironmentFile` gives
  the password to every agent.
- **Cause**: the child env builder copies the daemon env and removes only runtime control and
  desktop keys (`packages/server/src/server/paseo-env.ts:135`). Upstream has the settings list
  (`packages/server/src/server/config-environment.ts:5`), but uses it only for CLI-managed daemon
  launches (`config-environment.ts:89`). `PASEO_SERVER_ID` is not in it
  (`packages/server/src/server/server-id.ts:44`). The OMP MCP bridge does not use the builder
  (`packages/server/src/server/agent/providers/omp/agent.ts:2838`). Plugin servers get the whole
  daemon env (`packages/server/src/server/plugins/runtime.ts:337`).
- **Workaround**: keep the password out of env (`paseo daemon set-password`, a bcrypt hash in
  `config.json`). Other settings still leak.
- **Fix**: fork [child-env-hygiene](features/child-env-hygiene.md). Upstream proposal: strip
  `DAEMON_SETTING_ENV_KEYS` in `buildExternalProcessEnv`, add `PASEO_SERVER_ID` to the list. Move
  the list to a file with no imports (fork `daemon-setting-env-keys.ts`), so `paseo-env.ts` can
  import it with no cycle. Then the fork diff for the move disappears.
