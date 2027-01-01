import { createServer, type Server } from "node:http";
import { writeFile } from "node:fs/promises";
import { networkInterfaces } from "node:os";
import path from "node:path";
import pino from "pino";
import { WebSocket } from "ws";
import { afterEach, describe, expect, onTestFinished, test, vi } from "vitest";
import { createMemoryDeviceKeyStore, generateDeviceKeypair } from "@getpaseo/client";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { createTestLogger } from "../test-utils/test-logger.js";
import { createTempDir } from "../test-utils/temp-dir.js";
import { AccessService } from "./access/index.js";
import { computeAvatarRevision } from "./access/internal/avatars.js";
import { accessSchema } from "./access/internal/schema.js";
import { OWNER_PERMISSIONS } from "./authorization/index.js";
import { openDaemonDatabase } from "./database/index.js";
import { resolveDaemonVersion } from "./daemon-version.js";
import {
  makeOwnerIpcClient,
  makeTestDaemonClient,
} from "./plugins/test-fixtures/access-e2e-harness.js";
import {
  applyAvatars,
  loadAvatars,
  parsePrincipalsFile,
  provisionAccounts,
  TailnetAccounts,
} from "./tailnet-accounts.js";
import { TailnetProxy, type ProxyPeer } from "./tailnet-proxy.js";
import { createTestPaseoDaemon } from "./test-utils/paseo-daemon.js";
import { rawHello } from "./test-utils/raw-hello.js";

const LOGIN_HEADER = "tailscale-user-login";
const TAGS_HEADER = "tailscale-node-tags";
const PROXY_TAG = "tag:proxy";
const VERSION = resolveDaemonVersion(import.meta.url);
const OPERATOR = ["daemon.read", "workspace.read", "workspace.write"] as const;
const FILE = {
  principals: {
    "user:alice": OPERATOR,
    "tag:ci": ["daemon.read", "workspace.read"],
    "tag:build": ["daemon.read"],
    "user:root": ["daemon.read", "access.manage"],
  },
  bindings: [
    { login: "alice@example.com", principal: "user:alice" },
    { login: "alice-phone@example.com", principal: "user:alice", ceiling: ["daemon.read"] },
    { tag: "tag:ci", principal: "tag:ci" },
    { tag: "tag:build", principal: "tag:build" },
    { login: "root@example.com", principal: "user:root" },
  ],
};
const MANAGER = { permissions: OWNER_PERMISSIONS, accountId: "owner" };
// The smallest PNG header that upstream's square-image check accepts.
const PNG_1X1 = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00,
]);
const PNG_1X1_REVISION = computeAvatarRevision("image/png", PNG_1X1.toString("base64"));

interface FakeTailscaled {
  socket: string;
  requests: string[];
}

/** A LocalAPI whois stand-in: `tags` maps an IP to its node tags. Other IPs get 404. */
async function startFakeTailscaled(
  dir: string,
  tags: Record<string, string[] | "error">,
): Promise<FakeTailscaled> {
  const socket = path.join(dir, "tailscaled.sock");
  const requests: string[] = [];
  const server: Server = createServer((req, res) => {
    const addr = new URL(req.url ?? "", "http://x").searchParams.get("addr") ?? "";
    const ip = addr.replace(/:\d+$/, "").replace(/^\[|\]$/g, "");
    requests.push(ip);
    const entry = tags[ip];
    if (entry === undefined) {
      res.writeHead(404).end();
    } else if (entry === "error") {
      res.writeHead(500).end();
    } else {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ Node: { Tags: entry } }));
    }
  });
  await new Promise<void>((resolve) => server.listen(socket, resolve));
  onTestFinished(() => new Promise<void>((resolve) => server.close(() => resolve())));
  return { socket, requests };
}

async function writePrincipals(dir: string, content: unknown = FILE): Promise<string> {
  const file = path.join(dir, "principals.json");
  await writeFile(file, JSON.stringify(content));
  return file;
}

function proxyEnv(file: string, socket: string): NodeJS.ProcessEnv {
  return {
    PASEO_UBLT_PRINCIPAL_HEADER: "Tailscale-User-Login",
    PASEO_UBLT_TAGS_HEADER: "Tailscale-Node-Tags",
    PASEO_UBLT_PROXY_TAG: PROXY_TAG,
    PASEO_UBLT_PRINCIPALS_FILE: file,
    PASEO_UBLT_TAILSCALED_SOCKET: socket,
  };
}

function externalPeer(remoteAddress: string): ProxyPeer {
  return { transport: "direct", peer: "external", remoteAddress };
}

async function createAccessService(): Promise<AccessService> {
  const dir = await createTempDir("tailnet-accounts-db-");
  const database = openDaemonDatabase({
    path: path.join(dir, "paseo.db"),
    modules: [accessSchema],
    logger: pino({ level: "silent" }),
  });
  onTestFinished(() => database.close());
  return new AccessService({
    database,
    paseoHome: dir,
    serverId: "srv_test",
    daemonPublicKeyB64: "AAAA",
  });
}

async function loadProxy(tags: Record<string, string[] | "error">) {
  const dir = await createTempDir("tailnet-proxy-");
  const tailscaled = await startFakeTailscaled(dir, tags);
  const proxy = TailnetProxy.fromEnv(createTestLogger(), proxyEnv("", tailscaled.socket));
  if (!proxy) throw new Error("expected TailnetProxy");
  return { proxy, tailscaled };
}

describe("TailnetProxy", () => {
  test("is off without a header variable, and without a proxy tag", () => {
    expect(TailnetProxy.fromEnv(createTestLogger(), {})).toBeNull();
    expect(
      TailnetProxy.fromEnv(createTestLogger(), { PASEO_UBLT_TAGS_HEADER: TAGS_HEADER }),
    ).toBeNull();
  });

  test("reads the headers case-insensitively, splits tags, and treats empty ones as absent", async () => {
    const { proxy } = await loadProxy({});
    expect(proxy.readIdentity({ headers: { [LOGIN_HEADER]: "a@x", [TAGS_HEADER]: "" } })).toEqual({
      login: "a@x",
    });
    expect(
      proxy.readIdentity({ headers: { [LOGIN_HEADER]: "", [TAGS_HEADER]: "tag:a, tag:b,," } }),
    ).toEqual({ tags: ["tag:a", "tag:b"] });
    expect(proxy.readIdentity({ headers: { [LOGIN_HEADER]: "", [TAGS_HEADER]: " " } })).toBe(
      undefined,
    );
    expect(proxy.readIdentity(undefined)).toBeUndefined();
  });

  test("trusts only a direct external peer whose node has the proxy tag", async () => {
    const { proxy } = await loadProxy({
      "100.64.0.1": [PROXY_TAG],
      "100.64.0.2": ["tag:other"],
    });
    const logger = createTestLogger();
    expect(await proxy.isTrustedPeer(externalPeer("100.64.0.1"), logger)).toBe(true);
    expect(await proxy.isTrustedPeer(externalPeer("::ffff:100.64.0.1"), logger)).toBe(true);
    expect(await proxy.isTrustedPeer(externalPeer("100.64.0.2"), logger)).toBe(false);
    expect(await proxy.isTrustedPeer(externalPeer("192.0.2.9"), logger)).toBe(false);
    expect(
      await proxy.isTrustedPeer(
        { transport: "relay", peer: "external", remoteAddress: "100.64.0.1" },
        logger,
      ),
    ).toBe(false);
  });

  test("caches a whois answer but asks again after a failure", async () => {
    const { proxy, tailscaled } = await loadProxy({
      "100.64.0.1": [PROXY_TAG],
      "100.64.0.3": "error",
    });
    const logger = createTestLogger();
    await proxy.isTrustedPeer(externalPeer("100.64.0.1"), logger);
    await proxy.isTrustedPeer(externalPeer("100.64.0.1"), logger);
    expect(await proxy.isTrustedPeer(externalPeer("100.64.0.3"), logger)).toBe(false);
    expect(await proxy.isTrustedPeer(externalPeer("100.64.0.3"), logger)).toBe(false);
    expect(tailscaled.requests).toEqual(["100.64.0.1", "100.64.0.3", "100.64.0.3"]);
  });
});

describe("parsePrincipalsFile", () => {
  const parse = (content: unknown) => parsePrincipalsFile("p.json", JSON.stringify(content));

  test("reads principals and bindings", () => {
    const parsed = parse(FILE);
    expect([...parsed.principals.keys()]).toEqual([
      "user:alice",
      "tag:ci",
      "tag:build",
      "user:root",
    ]);
    expect(parsed.principals.get("tag:ci")).toEqual({
      label: "ci",
      permissions: ["daemon.read", "workspace.read"],
    });
    expect(parsed.bindings[1]).toEqual({
      kind: "login",
      value: "alice-phone@example.com",
      principal: "user:alice",
      ceiling: ["daemon.read"],
    });
  });

  test.each([
    ["the old login map", { "alice@example.com": ["daemon.read"], "*": ["daemon.read"] }],
    ["an unknown permission", { principals: { "user:bob": ["daemon.reed"] } }],
    ["no permissions", { principals: { "user:bob": [] } }],
    ["a bad principal id", { principals: { bob: ["daemon.read"] } }],
    [
      "two principals with one label",
      { principals: { "user:ci": ["daemon.read"], "tag:ci": ["daemon.read"] } },
    ],
    [
      "an unknown principal key",
      { principals: { "user:bob": { permissions: ["daemon.read"], color: "red" } } },
    ],
    [
      "a relative avatar path",
      { principals: { "user:bob": { permissions: ["daemon.read"], avatar: "bob.png" } } },
    ],
    ["a host principal", { principals: { "host:build-1": ["daemon.read"] } }],
    [
      "a binding to an unknown principal",
      { principals: {}, bindings: [{ login: "b@x", principal: "user:bob" }] },
    ],
    [
      "a binding with a login and a tag",
      {
        principals: { "tag:ci": ["daemon.read"] },
        bindings: [{ login: "b@x", tag: "tag:ci", principal: "tag:ci" }],
      },
    ],
    [
      "a tag without its prefix",
      { principals: { "tag:ci": ["daemon.read"] }, bindings: [{ tag: "ci", principal: "tag:ci" }] },
    ],
    [
      "two bindings for one login",
      {
        principals: { "user:a": ["daemon.read"], "user:b": ["daemon.read"] },
        bindings: [
          { login: "x@y", principal: "user:a" },
          { login: "x@y", principal: "user:b" },
        ],
      },
    ],
  ])("rejects %s", (_name, content) => {
    expect(() => parse(content)).toThrow(/^p\.json: /);
  });

  test("reads a principal object with an avatar", () => {
    const parsed = parse({
      principals: { "user:bob": { permissions: ["daemon.read"], avatar: "/srv/bob.png" } },
    });
    expect(parsed.principals.get("user:bob")).toEqual({
      label: "bob",
      permissions: ["daemon.read"],
      avatar: "/srv/bob.png",
    });
  });
});

describe("provisionAccounts", () => {
  test("upserts one account per principal, keeps its id, and revokes removed principals", async () => {
    const access = await createAccessService();
    const logger = createTestLogger();
    const first = provisionAccounts(access, parse(FILE).principals, logger);
    const again = provisionAccounts(access, parse(FILE).principals, logger);
    expect([...again]).toEqual([...first]);
    const alice = access.resolveAccount(first.get("user:alice")!);
    expect(alice).toMatchObject({ label: "alice", service: false, revokedAt: null });
    expect(new Set(alice!.permissions)).toEqual(new Set(OPERATOR));
    expect(access.resolveAccount(first.get("tag:ci")!)?.service).toBe(true);

    const { "tag:ci": _removed, ...kept } = FILE.principals;
    provisionAccounts(access, parse({ principals: kept }).principals, logger);
    await Promise.resolve();
    expect(access.resolveAccount(first.get("tag:ci")!)?.revokedAt).not.toBeNull();
    expect(access.resolveAccount(first.get("user:alice")!)?.revokedAt).toBeNull();

    const back = provisionAccounts(access, parse(FILE).principals, logger);
    expect(back.get("tag:ci")).toBe(first.get("tag:ci"));
    expect(access.resolveAccount(first.get("tag:ci")!)?.revokedAt).toBeNull();
  });

  test("leaves accounts that the file does not own", async () => {
    const access = await createAccessService();
    const { account } = access.upsertExternalAccount(MANAGER, {
      provider: "other",
      subject: "carol",
      label: "Carol",
      permissions: ["daemon.read"],
    });
    provisionAccounts(access, parse(FILE).principals, createTestLogger());
    expect(access.resolveAccount(account.id)?.revokedAt).toBeNull();
  });

  test("finds its accounts by the external key and metadata, not the label", async () => {
    const access = await createAccessService();
    const logger = createTestLogger();
    const first = provisionAccounts(access, parse(FILE).principals, logger);
    access.updateAccount(MANAGER, { accountId: first.get("tag:ci")!, label: "alice" });
    const again = provisionAccounts(access, parse(FILE).principals, logger);
    expect([...again]).toEqual([...first]);
    expect(access.resolveAccount(first.get("tag:ci")!)).toMatchObject({
      label: "ci",
      revokedAt: null,
    });
  });

  function parse(content: unknown) {
    return parsePrincipalsFile("p.json", JSON.stringify(content));
  }
});

describe("principal avatars", () => {
  const FILE_WITH_AVATAR = (avatar: string) => ({
    principals: { "user:alice": { permissions: OPERATOR, avatar }, "tag:ci": ["daemon.read"] },
  });

  async function provision(content: unknown) {
    const access = await createAccessService();
    const parsed = parsePrincipalsFile("p.json", JSON.stringify(content));
    const accountIds = provisionAccounts(access, parsed.principals, createTestLogger());
    return { access, accountIds, avatars: loadAvatars("p.json", parsed.principals) };
  }

  async function writeImage(bytes: Buffer): Promise<string> {
    const file = path.join(await createTempDir("tailnet-avatar-"), "avatar.png");
    await writeFile(file, bytes);
    return file;
  }

  test("sets a new avatar through upstream, which tells clients", async () => {
    const { access, accountIds, avatars } = await provision(
      FILE_WITH_AVATAR(await writeImage(PNG_1X1)),
    );
    const events: string[] = [];
    access.subscribe((event) => events.push(event.kind));
    await applyAvatars(access, accountIds, avatars, createTestLogger());
    const avatar = await access.getAccountAvatar(accountIds.get("user:alice")!);
    expect(avatar).toMatchObject({
      avatarRevision: PNG_1X1_REVISION,
      avatar: { mimeType: "image/png", data: PNG_1X1.toString("base64") },
    });
    expect(events).toContain("account_updated");
  });

  test("does nothing after a restart when the account has the same avatar", async () => {
    const content = FILE_WITH_AVATAR(await writeImage(PNG_1X1));
    const { access, accountIds, avatars } = await provision(content);
    await applyAvatars(access, accountIds, avatars, createTestLogger());
    const setAvatar = vi.spyOn(access, "setAccountAvatar");
    const parsed = parsePrincipalsFile("p.json", JSON.stringify(content));
    provisionAccounts(access, parsed.principals, createTestLogger());
    await applyAvatars(access, accountIds, avatars, createTestLogger());
    expect(setAvatar).not.toHaveBeenCalled();
    expect(access.resolveAccount(accountIds.get("user:alice")!)?.avatarRevision).toBe(
      PNG_1X1_REVISION,
    );
  });

  test.each([
    ["an invalid image", async () => writeImage(Buffer.from("not an image"))],
    ["a missing file", async () => "/nonexistent/avatar.png"],
  ])("refuses %s at start", async (_name, avatarPath) => {
    const parsed = parsePrincipalsFile(
      "p.json",
      JSON.stringify(FILE_WITH_AVATAR(await avatarPath())),
    );
    expect(() => loadAvatars("p.json", parsed.principals)).toThrow(
      /^p\.json: the avatar of "user:alice" \(/,
    );
  });

  test("a principal without an avatar keeps the one set in the app", async () => {
    const { access, accountIds, avatars } = await provision(FILE);
    const aliceId = accountIds.get("user:alice")!;
    await access.setAccountAvatar(MANAGER, {
      accountId: aliceId,
      source: { type: "upload", data: PNG_1X1.toString("base64") },
    });
    provisionAccounts(
      access,
      parsePrincipalsFile("p.json", JSON.stringify(FILE)).principals,
      createTestLogger(),
    );
    await applyAvatars(access, accountIds, avatars, createTestLogger());
    expect((await access.getAccountAvatar(aliceId)).avatarRevision).toBe(PNG_1X1_REVISION);
  });
});

describe("TailnetAccounts.match", () => {
  async function load() {
    const dir = await createTempDir("tailnet-accounts-");
    const env = { PASEO_UBLT_PRINCIPALS_FILE: await writePrincipals(dir) };
    const accounts = TailnetAccounts.fromEnv(createTestLogger(), await createAccessService(), env);
    if (!accounts) throw new Error("expected TailnetAccounts");
    return accounts;
  }

  test("maps a login, or exactly one bound tag", async () => {
    const accounts = await load();
    expect(accounts.match({ login: "alice@example.com" })).toMatchObject({
      binding: { principal: "user:alice" },
    });
    expect(accounts.match({ tags: ["tag:unbound", "tag:ci"] })).toMatchObject({
      binding: { principal: "tag:ci" },
    });
  });

  test.each([
    ["an unknown login", { login: "mallory@example.com" }],
    ["unbound tags", { tags: ["tag:unbound"] }],
    ["two bound tags", { tags: ["tag:ci", "tag:build"] }],
    ["a login and tags", { login: "alice@example.com", tags: ["tag:ci"] }],
  ])("refuses %s", async (_name, identity) => {
    expect(await load().then((accounts) => accounts.match(identity))).toHaveProperty("refusal");
  });
});

// A connection to this host's own non-loopback address has that address as its peer, which the
// daemon classifies as external, as it does a tailnet proxy.
function nonLoopbackIPv4(): string | undefined {
  return Object.values(networkInterfaces())
    .flat()
    .find((a) => a?.family === "IPv4" && !a.internal)?.address;
}

describe("daemon with tailnet bindings", () => {
  const envKeys = Object.keys(proxyEnv("", ""));
  afterEach(() => {
    for (const key of envKeys) delete process.env[key];
  });

  async function startDaemon(tags: Record<string, string[]>) {
    const dir = await createTempDir("tailnet-accounts-daemon-");
    const tailscaled = await startFakeTailscaled(dir, tags);
    Object.assign(process.env, proxyEnv(await writePrincipals(dir), tailscaled.socket));
    const daemon = await createTestPaseoDaemon({ listen: "0.0.0.0" });
    onTestFinished(() => daemon.close());
    const owner = makeOwnerIpcClient(daemon.ownerEndpoint!, VERSION, "tailnet_owner");
    onTestFinished(() => owner.close());
    await owner.connect();
    await owner.setAccessPolicy({ mode: "protected" });
    return { daemon, owner };
  }

  function proxiedClient(port: number, host: string, headers: Record<string, string>) {
    const client: DaemonClient = makeTestDaemonClient(
      `ws://${host}:${port}/ws`,
      VERSION,
      "tailnet",
      {
        deviceKeyStore: createMemoryDeviceKeyStore(generateDeviceKeypair()),
        webSocketFactory: ((url: string, options?: { headers?: Record<string, string> }) =>
          new WebSocket(url, {
            headers: { ...options?.headers, ...headers },
          })) as unknown as ConstructorParameters<typeof DaemonClient>[0]["webSocketFactory"],
      },
    );
    onTestFinished(() => client.close());
    return client;
  }

  const lanIp = nonLoopbackIPv4();

  test.skipIf(!lanIp)(
    "admits a bound login as its account, under the binding's ceiling, and pairs no device key",
    async () => {
      const { daemon, owner } = await startDaemon({ [lanIp!]: [PROXY_TAG] });
      const client = proxiedClient(daemon.port, lanIp!, {
        [LOGIN_HEADER]: "alice-phone@example.com",
        [TAGS_HEADER]: "",
      });
      await client.connect();
      const info = client.getLastServerInfoMessage();
      const accounts = (await owner.listAccessAccounts()).accounts;
      const alice = accounts.find((account) => account.label === "alice");
      expect(info?.currentAccount?.id).toBe(alice?.id);
      expect(info?.permissions).toEqual(["daemon.read"]);
      // The device proved its key during the hello, and it is still not a credential.
      expect(alice?.credentials).toEqual([]);
    },
  );

  // Upstream enrolls the proven key of a session that sets a policy with mandatory invites
  // (`AccessService.callerDeviceEnrollment`). A binding session has no proven key to enroll.
  test.skipIf(!lanIp)("a bound session that sets the policy pairs no device key", async () => {
    const { daemon, owner } = await startDaemon({ [lanIp!]: [PROXY_TAG] });
    const client = proxiedClient(daemon.port, lanIp!, { [LOGIN_HEADER]: "root@example.com" });
    await client.connect();
    await client.setAccessPolicy({ mode: "protected" });
    const accounts = (await owner.listAccessAccounts()).accounts;
    expect(accounts.find((account) => account.label === "root")?.credentials).toEqual([]);
  });

  test.skipIf(!lanIp)("refuses an unknown login and tags that match two bindings", async () => {
    const { daemon } = await startDaemon({ [lanIp!]: [PROXY_TAG] });
    for (const headers of [
      { [LOGIN_HEADER]: "mallory@example.com", [TAGS_HEADER]: "" },
      { [LOGIN_HEADER]: "", [TAGS_HEADER]: "tag:ci,tag:build" },
    ]) {
      expect(await rawHello({ host: lanIp, port: daemon.port, headers })).toMatchObject({
        kind: "closed",
      });
    }
  });

  test.skipIf(!lanIp)("ignores the headers from an untagged peer", async () => {
    const { daemon } = await startDaemon({ [lanIp!]: ["tag:other"] });
    const result = await rawHello({
      host: lanIp,
      port: daemon.port,
      headers: { [LOGIN_HEADER]: "alice@example.com" },
    });
    expect(result).toMatchObject({ kind: "closed" });
  });

  test("ignores the headers from a loopback peer", async () => {
    const { daemon } = await startDaemon({ "127.0.0.1": [PROXY_TAG] });
    const result = await rawHello({
      port: daemon.port,
      headers: { [LOGIN_HEADER]: "alice@example.com" },
    });
    expect(result).toMatchObject({ kind: "closed" });
  });
});
