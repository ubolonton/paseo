import type { IncomingMessage } from "node:http";
import type pino from "pino";
import {
  describeTailnetIdentity,
  type TailnetIdentity,
  type TailnetProxy,
} from "./tailnet-proxy.js";

type UpgradeCallback = (res: boolean, code?: number, message?: string) => void;

/**
 * Logs a WebSocket connection that this daemon refused before a session exists: at the HTTP
 * upgrade or at the hello. A client may report any of these as
 * an authentication failure, so each one must be visible on this side.
 */
export function logConnectionRejection(
  logger: pino.Logger,
  input: {
    stage: "upgrade" | "hello";
    remoteAddress: string | undefined;
    // At the upgrade: the proxy headers as received. At the hello: the identity after the trust
    // check (TailnetProxy.trustedIdentity logs headers that it does not trust).
    tailnetIdentity: TailnetIdentity | undefined;
    reason: string;
  },
): void {
  logger.warn(
    {
      stage: input.stage,
      remoteAddress: input.remoteAddress ?? null,
      tailnetIdentity: input.tailnetIdentity
        ? describeTailnetIdentity(input.tailnetIdentity)
        : null,
      reason: input.reason,
    },
    "Rejected WebSocket connection",
  );
}

export function logUpgradeRejection(
  logger: pino.Logger,
  request: IncomingMessage,
  tailnetProxy: TailnetProxy | null,
  reason: string,
): void {
  logConnectionRejection(logger, {
    stage: "upgrade",
    remoteAddress: request.socket?.remoteAddress,
    tailnetIdentity: tailnetProxy?.readIdentity(request),
    reason,
  });
}

/** Wraps a `verifyClient` callback so that each refused upgrade is logged. */
export function loggingUpgradeCallback(
  logger: pino.Logger,
  request: IncomingMessage,
  tailnetProxy: TailnetProxy | null,
  callback: UpgradeCallback,
): UpgradeCallback {
  return (res, code, message) => {
    if (!res) logUpgradeRejection(logger, request, tailnetProxy, `${code} ${message ?? ""}`);
    callback(res, code, message);
  };
}

/**
 * Logs a password change eviction once it is done. Upstream logs it per session at trace only, and
 * the evicted host links see an auth close. The caller handles a failed eviction.
 */
export function logPasswordChangeEviction(
  logger: pino.Logger,
  eviction: Promise<number>,
  reason: string,
): void {
  eviction.then(
    (sessions) =>
      logger.warn({ sessions, reason }, "Evicting sessions after daemon password change"),
    () => {},
  );
}
