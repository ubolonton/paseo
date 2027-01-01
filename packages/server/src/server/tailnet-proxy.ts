import { request as httpRequest } from "node:http";
import type pino from "pino";

// A reverse proxy on the tailnet names the tailnet identity behind a WebSocket in request headers:
// the login of an untagged node, or the tags of a tagged node. The daemon trusts the headers only
// when the TCP peer is a tailnet node with the proxy tag. The host's own tailscaled answers that
// (LocalAPI whois), so the trust follows the tailnet policy, which decides who can own the tag. No
// proxy address or shared secret is configured. The proxy must overwrite both headers on every
// request, or remove them (an HTTP proxy, not a TCP one).

const DEFAULT_TAILSCALED_SOCKET = "/var/run/tailscale/tailscaled.sock";
const WHOIS_TIMEOUT_MS = 2000;
// A tag change on the peer takes effect after this long.
const WHOIS_CACHE_MS = 30_000;
const WHOIS_CACHE_MAX = 1024;

/** The facts about a connection that decide whether its peer can be the proxy. */
export interface ProxyPeer {
  transport: "direct" | "relay" | "hub";
  peer: "loopback" | "local_ipc" | "external";
  remoteAddress?: string;
}

/**
 * What the proxy headers say. The proxy sends `login` for an untagged node and `tags` for a tagged
 * one. A request can carry both only when the proxy passed a client's copy through.
 */
export interface TailnetIdentity {
  login?: string;
  tags?: readonly string[];
}

/** For logs: `login:<login>`, `tags:<tag>,<tag>`, or both. */
export function describeTailnetIdentity(identity: TailnetIdentity): string {
  const parts: string[] = [];
  if (identity.login !== undefined) parts.push(`login:${identity.login}`);
  if (identity.tags !== undefined) parts.push(`tags:${identity.tags.join(",")}`);
  return parts.join(" ");
}

interface WhoisEntry {
  expiresAt: number;
  tags: Promise<readonly string[]>;
}

export class TailnetProxy {
  private readonly whoisCache = new Map<string, WhoisEntry>();

  private constructor(
    private readonly loginHeader: string | undefined,
    private readonly tagsHeader: string | undefined,
    private readonly proxyTag: string,
    private readonly tailscaledSocket: string,
  ) {}

  /**
   * Reads PASEO_UBLT_PRINCIPAL_HEADER (the login header), PASEO_UBLT_TAGS_HEADER,
   * PASEO_UBLT_PROXY_TAG and PASEO_UBLT_TAILSCALED_SOCKET once at daemon start. Returns null when
   * no header is set. Without a tag, it returns null too: a bare header is not trusted.
   */
  static fromEnv(logger: pino.Logger, env: NodeJS.ProcessEnv = process.env): TailnetProxy | null {
    const loginHeader = env.PASEO_UBLT_PRINCIPAL_HEADER?.trim().toLowerCase() || undefined;
    const tagsHeader = env.PASEO_UBLT_TAGS_HEADER?.trim().toLowerCase() || undefined;
    if (!loginHeader && !tagsHeader) return null;
    const proxyTag = env.PASEO_UBLT_PROXY_TAG?.trim();
    if (!proxyTag?.startsWith("tag:")) {
      logger.error(
        "PASEO_UBLT_PRINCIPAL_HEADER or PASEO_UBLT_TAGS_HEADER is set without PASEO_UBLT_PROXY_TAG " +
          "(tag:<name>). Tailnet bindings stay disabled.",
      );
      return null;
    }
    const socket = env.PASEO_UBLT_TAILSCALED_SOCKET?.trim() || DEFAULT_TAILSCALED_SOCKET;
    logger.info({ loginHeader, tagsHeader, proxyTag }, "Tailnet proxy headers enabled");
    return new TailnetProxy(loginHeader, tagsHeader, proxyTag, socket);
  }

  /**
   * The identity in the headers as received, or undefined when there is none. An empty header is
   * absent: the proxy sends both headers on every request, empty when one does not apply. Node.js joins
   * repeated custom headers with ", ". An appended client copy of the login header thus gives a
   * login that no binding matches. For tags, it adds tags; see `TailnetAccounts.match`.
   */
  readIdentity(request: unknown): TailnetIdentity | undefined {
    const headers = (request as { headers?: Record<string, unknown> } | undefined)?.headers;
    const login = this.loginHeader ? headers?.[this.loginHeader] : undefined;
    const tags = this.tagsHeader ? headers?.[this.tagsHeader] : undefined;
    const identity: TailnetIdentity = {
      ...(typeof login === "string" && login.length > 0 ? { login } : {}),
      ...(typeof tags === "string" && tags.trim().length > 0
        ? {
            tags: tags
              .split(",")
              .map((tag) => tag.trim())
              .filter((tag) => tag.length > 0),
          }
        : {}),
    };
    return identity.login === undefined && identity.tags === undefined ? undefined : identity;
  }

  /** The header identity when the peer is a trusted proxy, else undefined. */
  async trustedIdentity(
    request: unknown,
    peer: ProxyPeer,
    logger: pino.Logger,
  ): Promise<TailnetIdentity | undefined> {
    const identity = this.readIdentity(request);
    if (identity === undefined) return undefined;
    if (await this.isTrustedPeer(peer, logger)) return identity;
    logger.warn(
      { tailnetIdentity: describeTailnetIdentity(identity) },
      "Ignored tailnet proxy headers from an untrusted peer",
    );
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
            "Tailscale whois failed; tailnet proxy headers not trusted",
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
