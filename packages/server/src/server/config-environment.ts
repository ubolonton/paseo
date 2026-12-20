import { stripLinuxDesktopRuntimeEnv } from "./paseo-env.js";
import { DAEMON_SETTING_ENV_KEYS } from "./daemon-setting-env-keys.js";

export { DAEMON_SETTING_ENV_KEYS };

const CONFIG_CONTEXT_ENV_KEYS = [
  "PASEO_NODE_ENV",
  "PASEO_DESKTOP_MANAGED",
  "OPENAI_API_KEY",
  "OPENAI_BASE_URL",
  "OPENAI_STT_API_KEY",
  "OPENAI_TTS_API_KEY",
] as const;

export function configurationEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(
    [...DAEMON_SETTING_ENV_KEYS, ...CONFIG_CONTEXT_ENV_KEYS].map((key) => [key, env[key]]),
  );
}

export function daemonLaunchEnvironment(input: {
  env: NodeJS.ProcessEnv;
  home: string;
  mode: "managed" | "deployment";
  desktopManaged?: boolean;
  platform?: NodeJS.Platform;
}): NodeJS.ProcessEnv {
  const env = { ...input.env };
  if (input.mode === "managed") {
    for (const key of DAEMON_SETTING_ENV_KEYS) delete env[key];
  }
  delete env.PASEO_HOST;
  delete env.PASEO_DESKTOP_MANAGED;
  stripLinuxDesktopRuntimeEnv(env, { platform: input.platform });
  env.PASEO_HOME = input.home;
  if (input.desktopManaged) env.PASEO_DESKTOP_MANAGED = "1";
  return env;
}
