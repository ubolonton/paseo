import { writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { createTempDir, removeTempDir } from "../../../../test-utils/temp-dir.js";
import { createTestLogger } from "../../../../test-utils/test-logger.js";
import type { AgentManagerEvent, ManagedAgent } from "../../agent-manager.js";
import type { AgentSession } from "../../agent-sdk-types.js";
import { wrapSessionProvider } from "../../provider-registry.js";
import {
  ClaudeAiTitleTracker,
  IN_TURN_CHECK_INTERVAL_MS,
  loadClaudeAiTitleEnabled,
  readLastClaudeSessionTitle,
  type ClaudeAiTitleAgentManager,
} from "./claude-ai-title.js";

const AGENT_ID = "agent-1";
const FIRST_PROMPT = "Fix the login redirect\nIt loops on Safari.";
const PROVISIONAL_TITLE = "Fix the login redirect";
const SESSION_ID = "session-1";

function aiTitle(title: string): string {
  return JSON.stringify({ type: "ai-title", aiTitle: title, sessionId: SESSION_ID });
}

function customTitle(title: string): string {
  return JSON.stringify({ type: "custom-title", customTitle: title, sessionId: SESSION_ID });
}

function userRecord(text: string): string {
  return JSON.stringify({ type: "user", message: { role: "user", content: text } });
}

const turnCompleted = {
  type: "agent_stream",
  agentId: AGENT_ID,
  event: { type: "turn_completed", provider: "claude" },
} as AgentManagerEvent;

const assistantDelta = {
  type: "agent_stream",
  agentId: AGENT_ID,
  event: { type: "timeline", provider: "claude", item: { type: "assistant_message", text: "…" } },
} as AgentManagerEvent;

describe("PASEO_UBLT_CLAUDE_AI_TITLE", () => {
  test("is off when unset, so the daemon keeps upstream titles", () => {
    expect(loadClaudeAiTitleEnabled(createTestLogger(), {})).toBe(false);
    expect(loadClaudeAiTitleEnabled(createTestLogger(), { PASEO_UBLT_CLAUDE_AI_TITLE: "0" })).toBe(
      false,
    );
  });

  test("is on for 1 or true", () => {
    expect(loadClaudeAiTitleEnabled(createTestLogger(), { PASEO_UBLT_CLAUDE_AI_TITLE: "1" })).toBe(
      true,
    );
    expect(
      loadClaudeAiTitleEnabled(createTestLogger(), { PASEO_UBLT_CLAUDE_AI_TITLE: "TRUE" }),
    ).toBe(true);
  });

  test("stops the daemon on an unknown value", () => {
    expect(() =>
      loadClaudeAiTitleEnabled(createTestLogger(), { PASEO_UBLT_CLAUDE_AI_TITLE: "yes" }),
    ).toThrow(/PASEO_UBLT_CLAUDE_AI_TITLE/);
  });
});

describe("claude-ai-title", () => {
  let dir: string;
  let transcriptPath: string;
  let storedTitle: string | null;
  let configTitle: string | undefined;
  let clock: number;
  let tracker: ClaudeAiTitleTracker;

  async function writeTranscript(...records: string[]): Promise<void> {
    await writeFile(transcriptPath, `${records.join("\n")}\n`);
  }

  beforeEach(async () => {
    dir = await createTempDir("claude-ai-title-");
    transcriptPath = path.join(dir, `${SESSION_ID}.jsonl`);
    storedTitle = PROVISIONAL_TITLE;
    configTitle = undefined;
    clock = 0;
    // A live agent holds the registry wrapper, not the Claude session itself.
    const session = wrapSessionProvider("claude", {
      resolveTranscriptPath: async () => transcriptPath,
    } as Partial<AgentSession> as AgentSession);
    const agentManager = {
      subscribe: () => () => {},
      getAgent: () =>
        ({
          id: AGENT_ID,
          provider: "claude",
          config: { title: configTitle },
          session,
        }) as unknown as ManagedAgent,
      setTitle: async (_agentId: string, title: string) => {
        storedTitle = title;
      },
      getTimelinePrompts: async () => ({
        head: {},
        rows: [{ item: { type: "user_message", text: FIRST_PROMPT } }],
      }),
    } as unknown as ClaudeAiTitleAgentManager;
    tracker = new ClaudeAiTitleTracker({
      agentManager,
      agentStorage: { get: async () => ({ title: storedTitle }) as never },
      logger: createTestLogger(),
      now: () => clock,
    });
  });

  afterEach(async () => {
    await removeTempDir(dir);
  });

  test("adopts the ai-title over the first-prompt title at the turn end", async () => {
    await writeTranscript(userRecord(FIRST_PROMPT), aiTitle("Safari login redirect loop"));
    await tracker.onEvent(turnCompleted);
    expect(storedTitle).toBe("Safari login redirect loop");
  });

  test("adopts the ai-title during the first turn, then stops reading until the turn end", async () => {
    await writeTranscript(userRecord(FIRST_PROMPT));
    await tracker.onEvent(assistantDelta);
    expect(storedTitle).toBe(PROVISIONAL_TITLE);

    await writeTranscript(userRecord(FIRST_PROMPT), aiTitle("Safari login redirect loop"));
    clock += IN_TURN_CHECK_INTERVAL_MS - 1;
    await tracker.onEvent(assistantDelta);
    expect(storedTitle).toBe(PROVISIONAL_TITLE);
    clock += 1;
    await tracker.onEvent(assistantDelta);
    expect(storedTitle).toBe("Safari login redirect loop");

    await writeTranscript(userRecord(FIRST_PROMPT), aiTitle("Safari redirect fix"));
    clock += IN_TURN_CHECK_INTERVAL_MS;
    await tracker.onEvent(assistantDelta);
    expect(storedTitle).toBe("Safari login redirect loop");
    await tracker.onEvent(turnCompleted);
    expect(storedTitle).toBe("Safari redirect fix");
  });

  test("keeps a title that the user set through rename", async () => {
    storedTitle = "Login work";
    await writeTranscript(userRecord(FIRST_PROMPT), aiTitle("Safari login redirect loop"));
    await tracker.onEvent(turnCompleted);
    expect(storedTitle).toBe("Login work");
  });

  test("keeps a title given at creation", async () => {
    configTitle = PROVISIONAL_TITLE;
    await writeTranscript(userRecord(FIRST_PROMPT), aiTitle("Safari login redirect loop"));
    await tracker.onEvent(turnCompleted);
    expect(storedTitle).toBe(PROVISIONAL_TITLE);
  });

  test("keeps the title after a /rename in Claude Code", async () => {
    await writeTranscript(
      userRecord(FIRST_PROMPT),
      aiTitle("Safari login redirect loop"),
      customTitle("Redirect bug"),
    );
    await tracker.onEvent(turnCompleted);
    expect(storedTitle).toBe(PROVISIONAL_TITLE);
  });

  test("adopts a later ai-title only while the title is still automatic", async () => {
    await writeTranscript(userRecord(FIRST_PROMPT), aiTitle("Safari login redirect loop"));
    await tracker.onEvent(turnCompleted);
    await writeTranscript(userRecord(FIRST_PROMPT), aiTitle("Safari redirect fix"));
    await tracker.onEvent(turnCompleted);
    expect(storedTitle).toBe("Safari redirect fix");

    storedTitle = "Login work";
    await writeTranscript(userRecord(FIRST_PROMPT), aiTitle("Safari redirect and cookies"));
    await tracker.onEvent(turnCompleted);
    expect(storedTitle).toBe("Login work");
  });

  describe("readLastClaudeSessionTitle", () => {
    test("returns the last title record and ignores prompts that quote one", async () => {
      await writeTranscript(
        aiTitle("Old"),
        aiTitle("New"),
        userRecord(`please write {"type":"custom-title"} to the file`),
      );
      expect(await readLastClaudeSessionTitle(transcriptPath)).toEqual({
        kind: "ai",
        title: "New",
      });
    });

    test("finds a title record before a tail longer than one read chunk", async () => {
      await writeTranscript(customTitle("Renamed"), userRecord("x".repeat(200 * 1024)));
      expect(await readLastClaudeSessionTitle(transcriptPath)).toEqual({
        kind: "custom",
        title: "Renamed",
      });
    });

    test("returns null without a transcript", async () => {
      expect(await readLastClaudeSessionTitle(path.join(dir, "missing.jsonl"))).toBeNull();
    });
  });
});
