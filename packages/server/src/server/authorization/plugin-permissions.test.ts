import { describe, expect, test } from "vitest";
import type { SessionInboundMessage, SessionOutboundMessage } from "../messages.js";
import { SessionAuthorization } from "./index.js";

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
      "plugin.list.request",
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

  test("plugin RPC needs workspace.write", () => {
    const reader = new SessionAuthorization(["daemon.read", "workspace.read"]);
    expect(reader.allowsInbound(inbound("plugin.catalog.get.request"))).toBe(true);
    expect(reader.allowsInbound(inbound("plugin.rpc.invoke.request"))).toBe(false);
    expect(reader.allowsInbound(inbound("plugin.rpc.subscribe.request"))).toBe(false);
  });
});
