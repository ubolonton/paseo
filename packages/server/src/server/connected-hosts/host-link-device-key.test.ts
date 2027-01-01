import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, onTestFinished, test } from "vitest";
import { createTempDir } from "../../test-utils/temp-dir.js";
import { resolveDaemonVersion } from "../daemon-version.js";
import { DaemonStateGuard } from "../daemon-state-guard.js";
import { makeOwnerIpcClient } from "../plugins/test-fixtures/access-e2e-harness.js";
import { createTestPaseoDaemon } from "../test-utils/paseo-daemon.js";
import { hostLinkDeviceAuth, withoutInvite } from "./host-link-device-key.js";
import { ConnectedHosts } from "./index.js";

const VERSION = resolveDaemonVersion(import.meta.url);
const ACTOR = { sourceId: "owner", manageSources: true };

describe("withoutInvite", () => {
  test.each([
    ["ws://b:6767/ws?invite=tok", "ws://b:6767/ws"],
    ["tcp://b:6767?ssl=true&invite=tok", "tcp://b:6767?ssl=true"],
    ["ws://b:6767/ws", null],
    ["b:6767", null],
  ])("%s", (connection, expected) => {
    expect(withoutInvite(connection)).toBe(expected);
  });
});

describe("hostLinkDeviceAuth", () => {
  const input = {
    home: "/home",
    selfLabel: "a",
    knownServerId: () => null,
    onInviteConsumed: () => {},
  };

  test("gives a link with a password no key, so that it saves no Owner key", () => {
    expect(hostLinkDeviceAuth({ ...input, connection: "tcp://b:6767?password=pw" })).toEqual({});
  });

  test("keeps the keys where no client can read them", () => {
    const auth = hostLinkDeviceAuth({ ...input, connection: "ws://b:6767/ws" });
    expect(auth).toMatchObject({ deviceAuthMode: "enroll", deviceLabel: "a (host link)" });
    const guard = new DaemonStateGuard({ paseoHome: "/home", canAccessDaemonState: () => true });
    expect(
      guard.reachesDaemonState({
        cwd: "/home",
        relativePath: "hosts.json.device-keys/client-keypair.json.hosts/x.json",
      }),
    ).toBe(true);
  });
});

test("a link pairs with an invite once and signs in with its key after a restart", async () => {
  const destination = await createTestPaseoDaemon();
  onTestFinished(() => destination.close());
  const owner = makeOwnerIpcClient(destination.ownerEndpoint!, VERSION, "host_link_owner");
  onTestFinished(() => owner.close());
  await owner.connect();
  await owner.setAccessPolicy({ mode: "protected" });
  const { token } = await owner.createAccessInvitation({
    targetKind: "new_account",
    targetLabel: "host:a",
    targetPermissions: ["daemon.read"],
  });

  const home = await createTempDir("host-link-device-key-");
  const self = { serverId: "srv_a", label: "a" };
  const first = new ConnectedHosts({ home, self });
  onTestFinished(() => first.close());
  await first.add({ connection: `ws://127.0.0.1:${destination.port}/ws?invite=${token}` }, ACTOR);
  await expect
    .poll(async () => (await first.list()).hosts[0]?.status, { timeout: 15_000 })
    .toBe("online");
  await expect
    .poll(async () => JSON.parse(await readFile(join(home, "hosts.json"), "utf8"))[0].connection, {
      timeout: 10_000,
    })
    .toBe(`ws://127.0.0.1:${destination.port}/ws`);
  await first.close();

  const second = new ConnectedHosts({ home, self });
  onTestFinished(() => second.close());
  await expect
    .poll(async () => (await second.list()).hosts[0]?.status, { timeout: 15_000 })
    .toBe("online");
  const account = (await owner.listAccessAccounts()).accounts.find((a) => a.label === "host:a");
  expect(account?.credentials?.map((c) => c.label)).toEqual(["a (host link)"]);
});
