import { createServer, type Server } from "node:http";
import { writeFile } from "node:fs/promises";
import { networkInterfaces } from "node:os";
import path from "node:path";
import { hashSync } from "bcryptjs";
import { afterEach, describe, expect, onTestFinished, test } from "vitest";
import { createTestLogger } from "../test-utils/test-logger.js";
import { createTempDir } from "../test-utils/temp-dir.js";
import { createTestPaseoDaemon } from "./test-utils/paseo-daemon.js";
import { rawHello } from "./test-utils/raw-hello.js";
import { ProxyPrincipals, type ProxyPeer } from "./proxy-principals.js";

const HEADER = "x-test-login";
const PROXY_TAG = "tag:proxy";
const PASSWORD = "correct-password";
const PRINCIPALS = {
  "alice@example.com": ["daemon.read", "workspace.read", "workspace.write"],
  "*": ["daemon.read"],
};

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

async function writePrincipals(dir: string): Promise<string> {
  const file = path.join(dir, "principals.json");
  await writeFile(file, JSON.stringify(PRINCIPALS));
  return file;
}

function proxyEnv(file: string, socket: string): NodeJS.ProcessEnv {
  return {
    PASEO_UBLT_PRINCIPAL_HEADER: HEADER.toUpperCase(),
    PASEO_UBLT_PROXY_TAG: PROXY_TAG,
    PASEO_UBLT_PRINCIPALS_FILE: file,
    PASEO_UBLT_TAILSCALED_SOCKET: socket,
  };
}

function externalPeer(remoteAddress: string): ProxyPeer {
  return { transport: "direct", peer: "external", remoteAddress };
}

async function loadPrincipals(tags: Record<string, string[] | "error">) {
  const dir = await createTempDir("proxy-principals-");
  const tailscaled = await startFakeTailscaled(dir, tags);
  const principals = ProxyPrincipals.fromEnv(
    createTestLogger(),
    proxyEnv(await writePrincipals(dir), tailscaled.socket),
  );
  if (!principals) throw new Error("expected ProxyPrincipals");
  return { principals, tailscaled };
}

describe("ProxyPrincipals.fromEnv", () => {
  test("is off without the header variable", () => {
    expect(ProxyPrincipals.fromEnv(createTestLogger(), {})).toBeNull();
  });

  test("stays off without a proxy tag, so a bare header is never trusted", () => {
    const env = { PASEO_UBLT_PRINCIPAL_HEADER: HEADER, PASEO_UBLT_PRINCIPALS_FILE: "/nonexistent" };
    expect(ProxyPrincipals.fromEnv(createTestLogger(), env)).toBeNull();
  });

  test("stops the daemon on an unknown permission", async () => {
    const dir = await createTempDir("proxy-principals-");
    const file = path.join(dir, "principals.json");
    await writeFile(file, JSON.stringify({ bob: ["daemon.reed"] }));
    expect(() => ProxyPrincipals.fromEnv(createTestLogger(), proxyEnv(file, "/x"))).toThrow();
  });
});

describe("ProxyPrincipals", () => {
  test("gives a login its entry, the * entry as fallback, and nothing to an empty login", async () => {
    const { principals } = await loadPrincipals({});
    expect(principals.admission("alice@example.com")).toEqual({
      principalId: "proxy:alice@example.com",
      permissions: PRINCIPALS["alice@example.com"],
      authMethod: "plugin",
    });
    expect(principals.admission("bob@example.com")?.permissions).toEqual(["daemon.read"]);
    expect(principals.admission("")).toBeNull();
  });

  test("reads the header case-insensitively and ignores a missing request", async () => {
    const { principals } = await loadPrincipals({});
    expect(principals.readLogin({ headers: { [HEADER]: "alice@example.com" } })).toBe(
      "alice@example.com",
    );
    expect(principals.readLogin(undefined)).toBeUndefined();
  });

  test("trusts only a direct external peer whose node has the proxy tag", async () => {
    const { principals } = await loadPrincipals({
      "100.64.0.1": [PROXY_TAG],
      "100.64.0.2": ["tag:other"],
    });
    const logger = createTestLogger();
    expect(await principals.isTrustedPeer(externalPeer("100.64.0.1"), logger)).toBe(true);
    expect(await principals.isTrustedPeer(externalPeer("::ffff:100.64.0.1"), logger)).toBe(true);
    expect(await principals.isTrustedPeer(externalPeer("100.64.0.2"), logger)).toBe(false);
    expect(await principals.isTrustedPeer(externalPeer("192.0.2.9"), logger)).toBe(false);
    expect(
      await principals.isTrustedPeer(
        { transport: "relay", peer: "external", remoteAddress: "100.64.0.1" },
        logger,
      ),
    ).toBe(false);
  });

  test("caches a whois answer but asks again after a failure", async () => {
    const { principals, tailscaled } = await loadPrincipals({
      "100.64.0.1": [PROXY_TAG],
      "100.64.0.3": "error",
    });
    const logger = createTestLogger();
    await principals.isTrustedPeer(externalPeer("100.64.0.1"), logger);
    await principals.isTrustedPeer(externalPeer("100.64.0.1"), logger);
    expect(await principals.isTrustedPeer(externalPeer("100.64.0.3"), logger)).toBe(false);
    expect(await principals.isTrustedPeer(externalPeer("100.64.0.3"), logger)).toBe(false);
    expect(tailscaled.requests).toEqual(["100.64.0.1", "100.64.0.3", "100.64.0.3"]);
  });
});

// A connection to this host's own non-loopback address has that address as its peer, which the
// daemon classifies as external, as it does a tailnet proxy.
function nonLoopbackIPv4(): string | undefined {
  return Object.values(networkInterfaces())
    .flat()
    .find((a) => a?.family === "IPv4" && !a.internal)?.address;
}

describe("daemon with the proxy principal header", () => {
  const envKeys = Object.keys(proxyEnv("", ""));
  afterEach(() => {
    for (const key of envKeys) delete process.env[key];
  });

  async function startDaemon(tags: Record<string, string[]>) {
    const dir = await createTempDir("proxy-principals-daemon-");
    const tailscaled = await startFakeTailscaled(dir, tags);
    Object.assign(process.env, proxyEnv(await writePrincipals(dir), tailscaled.socket));
    const daemon = await createTestPaseoDaemon({
      listen: "0.0.0.0",
      auth: { password: hashSync(PASSWORD, 4) },
    });
    onTestFinished(() => daemon.close());
    return daemon;
  }

  const lanIp = nonLoopbackIPv4();

  test.skipIf(!lanIp)("admits a login from a tagged proxy without the password", async () => {
    const daemon = await startDaemon({ [lanIp!]: [PROXY_TAG] });
    const result = await rawHello({
      host: lanIp,
      port: daemon.port,
      headers: { [HEADER]: "alice@example.com" },
    });
    expect(result).toMatchObject({ kind: "server_info" });
    const permissions = result.kind === "server_info" ? result.payload.permissions : undefined;
    expect(new Set(permissions as string[])).toEqual(new Set(PRINCIPALS["alice@example.com"]));
  });

  test.skipIf(!lanIp)("ignores the header from an untagged peer", async () => {
    const daemon = await startDaemon({ [lanIp!]: ["tag:other"] });
    const result = await rawHello({
      host: lanIp,
      port: daemon.port,
      headers: { [HEADER]: "alice@example.com" },
    });
    expect(result).toMatchObject({ kind: "closed" });
  });

  test("ignores the header from a loopback peer", async () => {
    const daemon = await startDaemon({ "127.0.0.1": [PROXY_TAG] });
    const result = await rawHello({
      port: daemon.port,
      headers: { [HEADER]: "alice@example.com" },
    });
    expect(result).toMatchObject({ kind: "closed" });
  });
});
