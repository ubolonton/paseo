import { describe, expect, test } from "vitest";
import {
  buildSelfNodeCommand,
  createExternalCommandProcessEnv,
  createExternalProcessEnv,
} from "./paseo-env.js";

const daemonEnv = {
  PATH: "/usr/bin",
  PASEO_HOME: "/var/lib/paseo",
  OPENAI_API_KEY: "sk-test",
  SSH_ASKPASS_REQUIRE: "force",
  PASEO_PASSWORD: "secret",
  PASEO_LISTEN: "0.0.0.0:6767",
  PASEO_SERVER_ID: "srv-1",
  PASEO_UBLT_PRINCIPALS_FILE: "/etc/paseo/principals.json",
  PASEO_UBLT_CLAUDE_AI_TITLE: "1",
  PASEO_UBLT_FOO: "any",
};
const strippedKeys = [
  "PASEO_PASSWORD",
  "PASEO_LISTEN",
  "PASEO_SERVER_ID",
  "PASEO_UBLT_PRINCIPALS_FILE",
  "PASEO_UBLT_CLAUDE_AI_TITLE",
  "PASEO_UBLT_FOO",
];
const agentOverlay = { PASEO_AGENT_ID: "agent-1", PASEO_WORKSPACE_ID: "ws-1" };

describe("child env hygiene", () => {
  test.each([
    ["createExternalProcessEnv", () => createExternalProcessEnv(daemonEnv, agentOverlay)],
    [
      "createExternalCommandProcessEnv",
      () => createExternalCommandProcessEnv("claude", daemonEnv, agentOverlay),
    ],
    [
      "buildSelfNodeCommand",
      () => buildSelfNodeCommand([], createExternalProcessEnv(daemonEnv, agentOverlay)).env,
    ],
  ])("%s drops daemon settings and keeps the rest", (_name, build) => {
    const env = build();
    for (const key of strippedKeys) expect(env).not.toHaveProperty(key);
    expect(env).toMatchObject({
      PATH: "/usr/bin",
      PASEO_HOME: "/var/lib/paseo",
      OPENAI_API_KEY: "sk-test",
      SSH_ASKPASS_REQUIRE: "force",
      ...agentOverlay,
    });
  });

  test("buildSelfNodeCommand drops daemon settings from the daemon's own env", () => {
    const saved = process.env.PASEO_PASSWORD;
    process.env.PASEO_PASSWORD = "secret";
    try {
      expect(buildSelfNodeCommand([]).env).not.toHaveProperty("PASEO_PASSWORD");
    } finally {
      if (saved === undefined) delete process.env.PASEO_PASSWORD;
      else process.env.PASEO_PASSWORD = saved;
    }
  });

  test("an overlay can set a daemon setting again", () => {
    const overlay = { PASEO_LISTEN: "127.0.0.1:7777" };
    expect(createExternalProcessEnv(daemonEnv, overlay).PASEO_LISTEN).toBe("127.0.0.1:7777");
    const providerEnv = createExternalProcessEnv(daemonEnv, overlay);
    expect(buildSelfNodeCommand([], providerEnv).env.PASEO_LISTEN).toBe("127.0.0.1:7777");
  });
});
