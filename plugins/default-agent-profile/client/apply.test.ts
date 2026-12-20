import type { PluginComposer } from "@getpaseo/plugin/client";
import { describe, expect, test } from "vitest";
import { APPLIED_KEY, MAX_ATTEMPTS, applyProfile, failureReport, needsProfile } from "./apply.js";

function fakeComposer(input: {
  context?: PluginComposer["context"];
  provider?: string | null;
  metadata?: Record<string, string>;
  rejectProvider?: boolean;
}) {
  const calls: string[] = [];
  const metadata = { ...input.metadata };
  const agent = { provider: input.provider === undefined ? "claude" : input.provider, metadata };
  const composer = {
    context: input.context ?? "draft",
    agent,
    async setProvider(provider: string) {
      if (input.rejectProvider) throw new Error("Unknown or unavailable provider");
      agent.provider = provider;
      calls.push(`provider:${provider}`);
    },
    async setModel(model: string) {
      calls.push(`model:${model}`);
    },
    async setMode(mode: string) {
      calls.push(`mode:${mode}`);
    },
    async setThinking(thinking: string) {
      calls.push(`thinking:${thinking}`);
    },
    async setMetadata(patch: Record<string, string>) {
      Object.assign(metadata, patch);
      calls.push(`metadata:${JSON.stringify(patch)}`);
    },
  } as unknown as PluginComposer;
  return { composer, calls, metadata };
}

describe("needsProfile", () => {
  test("a resolved draft or New workspace composer needs the profile", () => {
    expect(needsProfile(fakeComposer({ context: "draft" }).composer, "a")).toBe(true);
    expect(needsProfile(fakeComposer({ context: "new-workspace" }).composer, "a")).toBe(true);
  });

  test("a running agent keeps its settings", () => {
    expect(needsProfile(fakeComposer({ context: "agent" }).composer, "a")).toBe(false);
  });

  test("a form without a provider needs the profile, as on a client without saved preferences", () => {
    expect(needsProfile(fakeComposer({ provider: null }).composer, "a")).toBe(true);
  });

  test("a composer marked for this token is done; another host or session applies again", () => {
    const { composer } = fakeComposer({ metadata: { [APPLIED_KEY]: "a" } });
    expect(needsProfile(composer, "a")).toBe(false);
    expect(needsProfile(composer, "b")).toBe(true);
  });
});

describe("applyProfile", () => {
  test("sets the provider first, then model, mode and thinking, then marks the composer", async () => {
    const { composer, calls } = fakeComposer({});
    await applyProfile(
      composer,
      { provider: "codex", model: "gpt", modeId: "auto", thinkingOptionId: "high" },
      "a",
    );
    expect(calls).toEqual([
      "provider:codex",
      "model:gpt",
      "mode:auto",
      "thinking:high",
      `metadata:{"${APPLIED_KEY}":"a"}`,
    ]);
    expect(needsProfile(composer, "a")).toBe(false);
  });

  test("sets only the fields that the profile sets", async () => {
    const { composer, calls } = fakeComposer({});
    await applyProfile(composer, { provider: "claude", modeId: "auto" }, "a");
    expect(calls).toEqual(["provider:claude", "mode:auto", `metadata:{"${APPLIED_KEY}":"a"}`]);
  });

  test("a form without a provider takes the profile, then keeps the user's later pick", async () => {
    const { composer, calls } = fakeComposer({ provider: null });
    await applyProfile(composer, { provider: "claude", model: "opus" }, "a");
    expect(composer.agent.provider).toBe("claude");
    await composer.setProvider("codex");
    expect(needsProfile(composer, "a")).toBe(false);
    expect(calls.at(-1)).toBe("provider:codex");
  });

  test("a refused provider leaves the composer unmarked for a retry", async () => {
    const { composer, metadata } = fakeComposer({ rejectProvider: true });
    await expect(applyProfile(composer, { provider: "codex" }, "a")).rejects.toThrow();
    expect(metadata[APPLIED_KEY]).toBeUndefined();
    expect(needsProfile(composer, "a")).toBe(true);
  });
});

describe("failureReport", () => {
  test("warns on the first failure, then stays quiet until it gives up", () => {
    const reports = Array.from({ length: MAX_ATTEMPTS }, (_, index) => failureReport(index + 1));
    expect(reports[0]).toBe("warn");
    expect(reports.slice(1, -1).every((report) => report === "quiet")).toBe(true);
    expect(reports.at(-1)).toBe("give-up");
  });
});
