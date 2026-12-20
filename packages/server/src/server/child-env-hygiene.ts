import { DAEMON_SETTING_ENV_KEYS } from "./daemon-setting-env-keys.js";
import type { ProcessEnvRecord } from "./paseo-env.js";

// Upstream setting that DAEMON_SETTING_ENV_KEYS does not list (server-id.ts).
const UPSTREAM_UNLISTED_SETTING_ENV_KEYS = ["PASEO_SERVER_ID"] as const;

// Fork-only daemon settings share this prefix (.claude/rules/ublt.md).
export const FORK_SETTING_ENV_PREFIX = "PASEO_UBLT_";

// Settings configure the daemon. Its children (agents, terminals, scripts, commands) do not get them.
const CHILD_STRIPPED_ENV_KEYS: readonly string[] = [
  ...DAEMON_SETTING_ENV_KEYS,
  ...UPSTREAM_UNLISTED_SETTING_ENV_KEYS,
];

/**
 * Copies a base environment without the daemon's settings, before the child builders apply
 * overlays. An overlay can set one of these keys again: overlays are explicit (profile env,
 * terminal env, lifecycle command env), and they do not leak the daemon's own value.
 */
export function withoutDaemonSettingEnv(baseEnv: ProcessEnvRecord): ProcessEnvRecord {
  const env = { ...baseEnv };
  for (const key of CHILD_STRIPPED_ENV_KEYS) delete env[key];
  for (const key of Object.keys(env)) {
    if (key.startsWith(FORK_SETTING_ENV_PREFIX)) delete env[key];
  }
  return env;
}
