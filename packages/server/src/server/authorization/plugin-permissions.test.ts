import { describe, expect, test } from "vitest";
import type { SessionInboundMessage, SessionOutboundMessage } from "../messages.js";
import { SessionAuthorization } from "./index.js";
import { normalizeContractPermissions } from "../plugins/plugin-process-protocol.js";

function inbound(type: SessionInboundMessage["type"]): SessionInboundMessage {
  return { type } as SessionInboundMessage;
}

function outbound(type: SessionOutboundMessage["type"]): SessionOutboundMessage {
  return { type } as SessionOutboundMessage;
}

describe("plugin permissions", () => {
  const user = new SessionAuthorization(["daemon.read", "workspace.write"]);

  test("a user session gets the catalog and uses plugin RPC", () => {
    for (const type of [
      "plugin.catalog.get.request",
      "plugin.rpc.invoke.request",
      "plugin.rpc.subscribe.request",
    ] as const) {
      expect(user.allowsInbound(inbound(type))).toBe(true);
    }
    for (const type of [
      "plugin.catalog.get.response",
      "plugin.rpc.invoke.response",
      "plugin.rpc.subscribe.response",
      "plugin.rpc.event",
      "plugin.rpc.closed",
    ] as const) {
      expect(user.allowsOutbound(outbound(type))).toBe(true);
    }
  });

  test("a user session cannot manage plugins", () => {
    for (const type of [
      "plugin.enable.request",
      "plugin.disable.request",
      "plugin.directory.install.request",
      "plugin.source.install.request",
      "plugin.remove.request",
      "plugin.logs.get.request",
    ] as const) {
      expect(user.allowsInbound(inbound(type))).toBe(false);
    }
  });

  test("an RPC that declares no permissions needs workspace.write", () => {
    expect(normalizeContractPermissions(undefined)).toEqual(["workspace.write"]);
    expect(normalizeContractPermissions([])).toEqual(["workspace.write"]);
    expect(normalizeContractPermissions("daemon.read")).toEqual(["daemon.read"]);
  });

  test("a reader gets the catalog", () => {
    const reader = new SessionAuthorization(["daemon.read", "workspace.read"]);
    expect(reader.allowsInbound(inbound("plugin.catalog.get.request"))).toBe(true);
  });
});
