import { afterEach, describe, expect, test } from "vitest";
import { hashSync } from "bcryptjs";
import { resolveDaemonVersion } from "./daemon-version.js";
import { createTestPaseoDaemon } from "./test-utils/paseo-daemon.js";
import {
  makeOwnerIpcClient,
  makeTestDaemonClient,
  writeTestPlugin,
} from "./plugins/test-fixtures/access-e2e-harness.js";

const VERSION = resolveDaemonVersion(import.meta.url);
const PASSWORD = "correct-password";
const LIMIT = ["daemon.read", "workspace.read"];
const PLUGIN_ID = "password-limit-probe";

// `manage` needs daemon.manage and counts its runs. `whoami` shows the account that a plugin
// handler sees for its caller. An `access.admit.before` hook, when present, makes the daemon
// refresh the admission from the account.
function probePluginSource(withAdmitHook: boolean): string {
  return `import { defineRpc } from "@getpaseo/plugin";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { z } from "zod";

let runs = 0;
const manage = defineRpc({ name: "manage", permissions: ["daemon.manage"], input: z.object({}), output: z.object({ ok: z.boolean() }) });
const countRuns = defineRpc({ name: "runs", permissions: ["daemon.manage"], input: z.object({}), output: z.object({ runs: z.number() }) });
const whoami = defineRpc({ name: "whoami", permissions: ["daemon.read"], input: z.object({}), output: z.object({ permissions: z.array(z.string()) }) });

export default function contribute(server: PluginServerContext) {
  server.handle(manage, async () => { runs += 1; return { ok: true }; });
  server.handle(countRuns, async () => ({ runs }));
  server.handle(whoami, async (_input, ctx) => ({ permissions: [...ctx.account.permissions] }));
  ${withAdmitHook ? 'server.addHook("access.admit.before", async () => undefined);' : ""}
  return () => {};
}`;
}

describe("PASEO_UBLT_PASSWORD_PERMISSIONS with plugins", () => {
  afterEach(() => {
    delete process.env.PASEO_UBLT_PASSWORD_PERMISSIONS;
  });

  test.each([
    { name: "without an admission hook", withAdmitHook: false },
    { name: "with an access.admit.before hook", withAdmitHook: true },
  ])(
    "a limited password session cannot run a daemon.manage plugin RPC ($name)",
    async ({ withAdmitHook }) => {
      process.env.PASEO_UBLT_PASSWORD_PERMISSIONS = LIMIT.join(",");
      const pluginDir = await writeTestPlugin(PLUGIN_ID, VERSION, probePluginSource(withAdmitHook));
      const daemon = await createTestPaseoDaemon({
        daemonVersion: VERSION,
        pluginsEnabled: true,
        auth: { password: hashSync(PASSWORD, 4) },
        plugins: { [PLUGIN_ID]: { source: "directory", path: pluginDir, enabled: true } },
      });
      const owner = makeOwnerIpcClient(daemon.ownerEndpoint!, VERSION, "clid_pw_limit_owner");
      const remote = makeTestDaemonClient(
        `ws://127.0.0.1:${daemon.port}/ws`,
        VERSION,
        "clid_pw_limit",
        { password: PASSWORD },
      );
      try {
        await owner.connect();
        await remote.connect();

        await expect(remote.invokePluginRpc(PLUGIN_ID, "manage", {})).rejects.toThrow();
        expect(await owner.invokePluginRpc(PLUGIN_ID, "runs", {})).toEqual({ runs: 0 });

        expect(new Set(remote.getLastServerInfoMessage()?.permissions)).toEqual(new Set(LIMIT));
        const seen = (await remote.invokePluginRpc(PLUGIN_ID, "whoami", {})) as {
          permissions: string[];
        };
        expect(new Set(seen.permissions)).toEqual(new Set(LIMIT));
      } finally {
        await remote.close().catch(() => undefined);
        await owner.close().catch(() => undefined);
        await daemon.close();
      }
    },
  );
});
