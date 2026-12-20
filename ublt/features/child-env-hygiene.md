# Child environment hygiene

Upstream, every agent, terminal, workspace script and command that the daemon starts inherits the
daemon's whole environment. A daemon configured by environment variables (a systemd
`EnvironmentFile`) gives its settings to its children, `PASEO_PASSWORD` included. With this
feature, the daemon removes its settings from the environment of its children.

## Removed

- Upstream daemon settings: `DAEMON_SETTING_ENV_KEYS` (`packages/server/src/server/daemon-setting-env-keys.ts`),
  such as `PASEO_LISTEN`, `PASEO_HOSTNAMES`, `PASEO_CORS_ORIGINS`, `PASEO_PASSWORD`,
  `PASEO_RELAY_*`, `PASEO_WEB_UI_*`, `PASEO_DICTATION_*`, `PASEO_LOG*`, `PORT`.
- `PASEO_SERVER_ID`.
- The fork's settings: every variable that starts with `PASEO_UBLT_`.

The full list is in `packages/server/src/server/child-env-hygiene.ts`.

## Kept

- `PASEO_HOME`. The `paseo` CLI in an agent finds the local daemon through it, and connects over
  the owner socket, with no password.
- The variables that the daemon sets for a child: `PASEO_AGENT_ID`, `PASEO_WORKSPACE_ID`,
  `PASEO_PORT`, terminal activity variables.
- All other variables: `PATH`, provider credentials (`OPENAI_*`, `ANTHROPIC_*`),
  `SSH_ASKPASS_REQUIRE`.

## Setting a removed variable on purpose

An explicit env still applies: agent profile and provider `env`, terminal `env`, `paseo.json`
script env. Such a value comes from its own configuration, not from the daemon.

## Limits

- The `paseo` CLI in an agent that targets another daemon by `PASEO_HOST` no longer gets the
  password from the environment. Put it in the host URI, or set it in the agent profile `env`.
- The daemon's internal Node workers still inherit the whole environment: plugin servers, the
  plugin compiler, the local speech worker, the process launcher helper. The terminal worker does
  not.
