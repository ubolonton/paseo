import { join } from "node:path";
import { createFileDeviceKeyStore, parseHostTarget } from "@getpaseo/client/node";
import type { DaemonClientConfig } from "@getpaseo/client/internal/daemon-client";

// A connected-host link signs in to the destination with a device key of its own, paired once with
// an invite like any client (ADR 0025 of the home lab). Upstream links have no key store, so without
// a password they cannot sign in to a protected daemon.

// The "hosts.json." prefix puts the keys among the `$PASEO_HOME` secrets that `DaemonStateGuard`
// refuses to every client. The store keeps one key per destination `serverId` in it.
const KEY_STORE_HOME = "hosts.json.device-keys";

/**
 * Device key options for the client of a link. A link with a password gets none, as a password-only
 * CLI command: upstream would save an Owner key for a password sign-in. With an invite in the
 * connection, the link pairs a new key, saved once the destination redeems the invite.
 * `knownServerId` is the destination that the registration pinned, if any.
 */
export function hostLinkDeviceAuth(input: {
  home: string;
  connection: string;
  selfLabel: string;
  knownServerId: () => string | null;
  onInviteConsumed: () => void;
}): Pick<
  DaemonClientConfig,
  "deviceKeyStore" | "deviceAuthMode" | "deviceLabel" | "onInviteConsumed"
> {
  if (parseHostTarget(input.connection).password) return {};
  const store = createFileDeviceKeyStore({ paseoHome: join(input.home, KEY_STORE_HOME) });
  return {
    deviceKeyStore: {
      // A new client does not know the destination until its challenge. Without the pinned id, its
      // first hello carries a new key, and it reconnects with the saved one.
      getOrCreateKeypair: (serverId) =>
        store.getOrCreateKeypair(serverId ?? input.knownServerId() ?? undefined),
      perDaemon: store.perDaemon,
    },
    deviceAuthMode: "enroll",
    deviceLabel: `${input.selfLabel} (host link)`,
    onInviteConsumed: input.onInviteConsumed,
  };
}

/**
 * The connection without the `invite` query parameter, or null when it has none. An invite works
 * once, so the saved connection must drop it after the redemption. Relay pairing URLs carry the
 * invite in the offer, and keep it.
 */
export function withoutInvite(connection: string): string | null {
  let url: URL;
  try {
    url = new URL(connection);
  } catch {
    return null;
  }
  if (!url.searchParams.has("invite")) return null;
  url.searchParams.delete("invite");
  return url.toString();
}
