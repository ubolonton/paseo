import fs from "node:fs";
import { request as httpRequest } from "node:http";
import type pino from "pino";
import { parseDaemonPermissions, type DaemonPermission } from "./authorization/index.js";
import type { SessionAdmission } from "./websocket-server.js";

// Opt-in: a trusted reverse proxy names the human behind a WebSocket in a request header. The
// daemon admits that connection as `proxy:<login>` with the permissions that the principals file
// lists for the login, and ignores a daemon password that the client also gives. A login without an
// entry goes to the password check.
//
// Trust boundary: the daemon trusts the header only when the TCP peer is a tailnet node with the
// proxy tag. The host's own tailscaled answers that (LocalAPI whois), so the trust follows the
// tailnet policy, which decides who can own the tag. No proxy address or shared secret is
// configured. The proxy must overwrite the header on every request (an HTTP proxy, not a TCP one).

const DEFAULT_TAILSCALED_SOCKET = "/var/run/tailscale/tailscaled.sock";
const WHOIS_TIMEOUT_MS = 2000;
// A tag change on the peer takes effect after this long.
const WHOIS_CACHE_MS = 30_000;
const WHOIS_CACHE_MAX = 1024;
// The principals file entry for any login without its own entry.
const DEFAULT_LOGIN_KEY = "*";

/** The facts about a connection that decide whether its peer can be the proxy. */
export interface ProxyPeer {
  transport: "direct" | "relay" | "hub";
  peer: "loopback" | "local_ipc" | "external";
  remoteAddress?: string;
}

interface WhoisEntry {
  expiresAt: number;
  tags: Promise<readonly string[]>;
}

export class ProxyPrincipals {
  private readonly whoisCache = new Map<string, WhoisEntry>();

  private constructor(
    private readonly header: string,
    private readonly proxyTag: string,
    private readonly permissionsByLogin: ReadonlyMap<string, readonly DaemonPermission[]>,
    private readonly tailscaledSocket: string,
  ) {}

  /**
   * Reads PASEO_UBLT_PRINCIPAL_HEADER, PASEO_UBLT_PROXY_TAG, PASEO_UBLT_PRINCIPALS_FILE and
   * PASEO_UBLT_TAILSCALED_SOCKET once at daemon start. Returns null when the feature is off.
   * Without a tag, the feature stays off: a bare header is not trusted. Throws on an invalid
   * principals file, so that a typo stops the daemon.
   */
  static fromEnv(
    logger: pino.Logger,
    env: NodeJS.ProcessEnv = process.env,
  ): ProxyPrincipals | null {
    const header = env.PASEO_UBLT_PRINCIPAL_HEADER?.trim().toLowerCase();
    if (!header) return null;
    const proxyTag = env.PASEO_UBLT_PROXY_TAG?.trim();
    const file = env.PASEO_UBLT_PRINCIPALS_FILE?.trim();
    if (!proxyTag?.startsWith("tag:") || !file) {
      logger.error(
        "PASEO_UBLT_PRINCIPAL_HEADER is set without PASEO_UBLT_PROXY_TAG (tag:<name>) or " +
          "PASEO_UBLT_PRINCIPALS_FILE. The proxy principal header stays disabled.",
      );
      return null;
    }
    // Read once, while the daemon starts and before it accepts connections. Async would need the
    // constructor of the WebSocket server to change, an upstream touch point.
    // oxlint-disable-next-line paseo/no-sync-io
    const permissionsByLogin = parsePrincipalsFile(file, fs.readFileSync(file, "utf8"));
    const socket = env.PASEO_UBLT_TAILSCALED_SOCKET?.trim() || DEFAULT_TAILSCALED_SOCKET;
    logger.info(
      { header, proxyTag, logins: [...permissionsByLogin.keys()] },
      "Proxy principal header enabled",
    );
    return new ProxyPrincipals(header, proxyTag, permissionsByLogin, socket);
  }

  /**
   * The login in the principal header, or undefined. Node.js joins repeated custom headers with
   * ", ". A client copy of the header that the proxy appended to, instead of replaced, thus gives a
   * login that no entry matches.
   */
  readLogin(request: unknown): string | undefined {
    const headers = (request as { headers?: Record<string, unknown> } | undefined)?.headers;
    const login = headers?.[this.header];
    return typeof login === "string" ? login : undefined;
  }

  /** Returns null when the login has no entry and the file has no "*" entry. */
  admission(login: string): SessionAdmission | null {
    const permissions =
      this.permissionsByLogin.get(login) ?? this.permissionsByLogin.get(DEFAULT_LOGIN_KEY);
    if (login.length === 0 || !permissions) return null;
    // "plugin" is upstream's method for a login that an outside authenticator vouches for. Such a
    // login does not rest on the daemon password, so a password change keeps it.
    return { principalId: `proxy:${login}`, permissions, authMethod: "plugin" };
  }

  /** The header login when the peer is a trusted proxy, else undefined. */
  async trustedLogin(
    request: unknown,
    peer: ProxyPeer,
    logger: pino.Logger,
  ): Promise<string | undefined> {
    const login = this.readLogin(request);
    if (login === undefined) return undefined;
    if (await this.isTrustedPeer(peer, logger)) return login;
    logger.warn({ proxyLogin: login }, "Ignored proxy principal header from an untrusted peer");
    return undefined;
  }

  /** True when tailscaled says that the direct TCP peer is a node with the proxy tag. */
  async isTrustedPeer(peer: ProxyPeer, logger: pino.Logger): Promise<boolean> {
    if (peer.transport !== "direct" || peer.peer !== "external" || !peer.remoteAddress) {
      return false;
    }
    const ip = peer.remoteAddress.toLowerCase().replace(/^::ffff:/, "");
    const now = Date.now();
    let entry = this.whoisCache.get(ip);
    if (!entry || entry.expiresAt <= now) {
      if (this.whoisCache.size >= WHOIS_CACHE_MAX) this.whoisCache.clear();
      const fresh: WhoisEntry = {
        expiresAt: now + WHOIS_CACHE_MS,
        // Never rejects. A failure is not cached: the next connection asks again.
        tags: whoisTags(this.tailscaledSocket, ip).catch((err: unknown) => {
          if (this.whoisCache.get(ip) === fresh) this.whoisCache.delete(ip);
          logger.warn(
            { err, remoteAddress: ip },
            "Tailscale whois failed; proxy principal header not trusted",
          );
          return [];
        }),
      };
      entry = fresh;
      this.whoisCache.set(ip, entry);
    }
    return (await entry.tags).includes(this.proxyTag);
  }
}

function parsePrincipalsFile(
  file: string,
  text: string,
): ReadonlyMap<string, readonly DaemonPermission[]> {
  const raw: unknown = JSON.parse(text);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`${file}: expected an object that maps login to a permission list`);
  }
  const permissionsByLogin = new Map<string, readonly DaemonPermission[]>();
  for (const [login, permissions] of Object.entries(raw)) {
    if (!Array.isArray(permissions) || !permissions.every((p) => typeof p === "string")) {
      throw new Error(`${file}: the permissions of "${login}" must be an array of strings`);
    }
    permissionsByLogin.set(login, parseDaemonPermissions(permissions));
  }
  return permissionsByLogin;
}

// Resolves to the peer node's tags, [] for a non-tailnet address (HTTP 404). Rejects when
// tailscaled does not answer or answers with an error.
function whoisTags(socketPath: string, ip: string): Promise<readonly string[]> {
  // LocalAPI whois takes ip:port. Any port works for a node lookup.
  const addr = ip.includes(":") ? `[${ip}]:1` : `${ip}:1`;
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        socketPath,
        path: `/localapi/v0/whois?addr=${encodeURIComponent(addr)}`,
        headers: { Host: "local-tailscaled.sock" },
        timeout: WHOIS_TIMEOUT_MS,
      },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => (body += chunk));
        res.on("end", () => {
          const tags = parseWhoisResponse(addr, res.statusCode, body);
          if (tags instanceof Error) reject(tags);
          else resolve(tags);
        });
      },
    );
    req.on("timeout", () => req.destroy(new Error(`whois ${addr}: timeout`)));
    req.on("error", reject);
    req.end();
  });
}

function parseWhoisResponse(
  addr: string,
  statusCode: number | undefined,
  body: string,
): readonly string[] | Error {
  if (statusCode === 404) return [];
  if (statusCode !== 200) return new Error(`whois ${addr}: HTTP ${statusCode}`);
  try {
    const tags = (JSON.parse(body) as { Node?: { Tags?: unknown } })?.Node?.Tags;
    return Array.isArray(tags) ? tags.filter((t): t is string => typeof t === "string") : [];
  } catch (err) {
    return err instanceof Error ? err : new Error(String(err));
  }
}
