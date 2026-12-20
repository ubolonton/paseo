import fsPromises from "node:fs/promises";
import type pino from "pino";
import type { AgentManager, AgentManagerEvent } from "../../agent-manager.js";
import type { AgentStorage } from "../../agent-storage.js";
import { resolveCreateAgentTitles } from "../../create-agent-title.js";

export const CLAUDE_AI_TITLE_ENV = "PASEO_UBLT_CLAUDE_AI_TITLE";

const ENABLED_VALUES = new Set(["1", "true"]);
const DISABLED_VALUES = new Set(["", "0", "false"]);

/**
 * Reads PASEO_UBLT_CLAUDE_AI_TITLE once at daemon start. Upstream names an agent after its first
 * prompt line and ignores Claude Code's `ai-title`. On, a live Claude agent takes the `ai-title`
 * while its title is still automatic. Throws on an unknown value, so that a typo stops the daemon.
 */
export function loadClaudeAiTitleEnabled(
  logger: pino.Logger,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const raw = (env[CLAUDE_AI_TITLE_ENV] ?? "").trim().toLowerCase();
  if (DISABLED_VALUES.has(raw)) return false;
  if (!ENABLED_VALUES.has(raw)) {
    throw new Error(`${CLAUDE_AI_TITLE_ENV} must be 1, true, 0 or false; got "${raw}"`);
  }
  logger.info("Claude ai-title adoption enabled");
  return true;
}

export interface ClaudeSessionTitle {
  /** `custom` comes from `/rename`, `ai` from Claude Code's automatic summary. */
  kind: "custom" | "ai";
  title: string;
}

const TITLE_RECORD_KINDS = {
  "custom-title": { kind: "custom", field: "customTitle" },
  "ai-title": { kind: "ai", field: "aiTitle" },
} as const;
const TITLE_RECORD_NEEDLES = Object.keys(TITLE_RECORD_KINDS).map((type) =>
  Buffer.from(`"${type}"`),
);
const TITLE_SCAN_CHUNK_BYTES = 64 * 1024;

function parseTitleRecord(record: Buffer): ClaudeSessionTitle | null {
  // Only records holding a needle are decoded. A needle in a prompt still fails the type check.
  if (!TITLE_RECORD_NEEDLES.some((needle) => record.includes(needle))) return null;
  let entry: unknown;
  try {
    entry = JSON.parse(record.toString("utf8").trim());
  } catch {
    return null;
  }
  if (typeof entry !== "object" || entry === null) return null;
  const fields = entry as Record<string, unknown>;
  if (fields.isSidechain || typeof fields.type !== "string") return null;
  const spec = TITLE_RECORD_KINDS[fields.type as keyof typeof TITLE_RECORD_KINDS];
  if (!spec) return null;
  const title = fields[spec.field];
  const normalized = typeof title === "string" ? title.trim() : "";
  return normalized ? { kind: spec.kind, title: normalized } : null;
}

/**
 * Returns the last `custom-title` or `ai-title` record of a transcript, or null when there is none
 * or no transcript. Claude Code appends the current title record after every turn, and stops
 * writing `ai-title` after a `/rename`, so the last title record is the current title and sits near
 * the end. The scan reads backwards a chunk at a time, like `readLastClaudeCustomTitle` in
 * `agent.ts`, so a long transcript costs only its tail.
 */
export async function readLastClaudeSessionTitle(
  filePath: string,
): Promise<ClaudeSessionTitle | null> {
  let handle: fsPromises.FileHandle;
  try {
    handle = await fsPromises.open(filePath, "r");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  try {
    let end = (await handle.stat()).size;
    // Unfinished record pieces in reverse file order.
    let pieces: Buffer[] = [];
    while (end > 0) {
      const length = Math.min(TITLE_SCAN_CHUNK_BYTES, end);
      const chunk = Buffer.alloc(length);
      await handle.read(chunk, 0, length, end - length);
      let recordEnd = chunk.length;
      for (
        let at = chunk.lastIndexOf(10);
        at >= 0;
        at = at === 0 ? -1 : chunk.lastIndexOf(10, at - 1)
      ) {
        pieces.push(chunk.subarray(at + 1, recordEnd));
        const title = parseTitleRecord(Buffer.concat(pieces.toReversed()));
        if (title) return title;
        pieces = [];
        recordEnd = at;
      }
      if (recordEnd > 0) pieces.push(chunk.subarray(0, recordEnd));
      end -= length;
    }
    return parseTitleRecord(Buffer.concat(pieces.toReversed()));
  } finally {
    await handle.close();
  }
}

export type ClaudeAiTitleChoice =
  | { action: "set"; title: string }
  | {
      action: "keep";
      reason: "no-ai-title" | "creation-title" | "explicit-title" | "already-set";
    };

/**
 * Returns the `ai-title` to set, or why the current title stays. Upstream does not record
 * whether a title is explicit, so a title counts as automatic when it is empty or one of
 * `automaticTitles`: the title Paseo derives from the first prompt, and the `ai-title` values seen
 * before. Any other title came from the user or the creator. A creation title (`configTitle`) and a
 * `/rename` (a `custom` transcript title) are always explicit.
 */
export function chooseClaudeAiTitle(input: {
  currentTitle: string | null;
  configTitle: string | null | undefined;
  automaticTitles: ReadonlySet<string>;
  transcriptTitle: ClaudeSessionTitle | null;
}): ClaudeAiTitleChoice {
  const { currentTitle, configTitle, automaticTitles, transcriptTitle } = input;
  if (transcriptTitle?.kind !== "ai") return { action: "keep", reason: "no-ai-title" };
  if (configTitle?.trim()) return { action: "keep", reason: "creation-title" };
  const current = currentTitle?.trim() ?? "";
  if (current && !automaticTitles.has(current)) return { action: "keep", reason: "explicit-title" };
  return transcriptTitle.title === current
    ? { action: "keep", reason: "already-set" }
    : { action: "set", title: transcriptTitle.title };
}

/** A check during a turn waits this long after the previous one. */
export const IN_TURN_CHECK_INTERVAL_MS = 10_000;

interface AgentTitleState {
  automaticTitles: Set<string>;
  firstPromptTitleKnown: boolean;
  /** A title record was found. Until then, checks also run during a turn. */
  titleRecordSeen: boolean;
  lastCheckAt: number;
  checking: boolean;
  recheck: boolean;
}

export type ClaudeAiTitleAgentManager = Pick<
  AgentManager,
  "subscribe" | "getAgent" | "setTitle" | "getTimelinePrompts"
>;

interface ClaudeAiTitleDeps {
  agentManager: ClaudeAiTitleAgentManager;
  agentStorage: Pick<AgentStorage, "get">;
  logger: pino.Logger;
  now?: () => number;
}

/**
 * Sets the title of live Claude agents from the `ai-title` that Claude Code writes to the
 * transcript. The transcript is read at every turn end. Claude Code writes the first `ai-title`
 * seconds into the first turn, so until a title record is found, the transcript is also read
 * during a turn, at most every `IN_TURN_CHECK_INTERVAL_MS`. Returns the unsubscribe function.
 */
export function installClaudeAiTitle(deps: ClaudeAiTitleDeps): () => void {
  const tracker = new ClaudeAiTitleTracker(deps);
  return deps.agentManager.subscribe(
    (event) => {
      void tracker.onEvent(event);
    },
    { replayState: false },
  );
}

export class ClaudeAiTitleTracker {
  private readonly agentManager: ClaudeAiTitleAgentManager;
  private readonly agentStorage: Pick<AgentStorage, "get">;
  private readonly logger: pino.Logger;
  private readonly now: () => number;
  private readonly states = new Map<string, AgentTitleState>();

  constructor(deps: ClaudeAiTitleDeps) {
    this.agentManager = deps.agentManager;
    this.agentStorage = deps.agentStorage;
    this.logger = deps.logger.child({ module: "claude-ai-title" });
    this.now = deps.now ?? Date.now;
  }

  /** Resolves when the check that the event started ends. */
  async onEvent(event: AgentManagerEvent): Promise<void> {
    if (event.type === "agent_removed") {
      this.states.delete(event.agentId);
      return;
    }
    if (event.type !== "agent_stream") return;
    if (this.agentManager.getAgent(event.agentId)?.provider !== "claude") return;
    const state = this.stateFor(event.agentId);
    const turnEnded = event.event.type === "turn_completed";
    const inTurnCheckDue =
      !state.titleRecordSeen && this.now() - state.lastCheckAt >= IN_TURN_CHECK_INTERVAL_MS;
    if (turnEnded || inTurnCheckDue) await this.check(event.agentId, state);
  }

  private stateFor(agentId: string): AgentTitleState {
    let state = this.states.get(agentId);
    if (!state) {
      state = {
        automaticTitles: new Set(),
        firstPromptTitleKnown: false,
        titleRecordSeen: false,
        lastCheckAt: Number.NEGATIVE_INFINITY,
        checking: false,
        recheck: false,
      };
      this.states.set(agentId, state);
    }
    return state;
  }

  /** Runs one check at a time per agent. A trigger during a check runs one more after it. */
  private async check(agentId: string, state: AgentTitleState): Promise<void> {
    if (state.checking) {
      state.recheck = true;
      return;
    }
    state.checking = true;
    try {
      do {
        state.recheck = false;
        state.lastCheckAt = this.now();
        await this.checkOnce(agentId, state);
      } while (state.recheck);
    } catch (error) {
      this.logger.warn({ err: error, agentId }, "Failed to adopt the Claude ai-title");
    } finally {
      state.checking = false;
    }
  }

  private async checkOnce(agentId: string, state: AgentTitleState): Promise<void> {
    const skip = (reason: string, details?: object) =>
      this.logger.debug({ agentId, reason, ...details }, "Claude ai-title check skipped");
    const agent = this.agentManager.getAgent(agentId);
    if (!agent?.session) return skip("no-live-session");
    if (!agent.session.resolveTranscriptPath) return skip("session-without-transcript");
    const transcriptPath = await agent.session.resolveTranscriptPath();
    if (!transcriptPath) return skip("transcript-path-unknown");
    const transcriptTitle = await readLastClaudeSessionTitle(transcriptPath);
    if (!transcriptTitle) return skip("no-title-record", { transcriptPath });
    state.titleRecordSeen = true;
    if (transcriptTitle.kind !== "ai") return skip("renamed-in-claude-code", { transcriptPath });
    await this.learnFirstPromptTitle(agentId, state);
    const currentTitle = (await this.agentStorage.get(agentId))?.title ?? null;
    const choice = chooseClaudeAiTitle({
      currentTitle,
      configTitle: agent.config.title,
      automaticTitles: state.automaticTitles,
      transcriptTitle,
    });
    state.automaticTitles.add(transcriptTitle.title);
    if (choice.action === "keep") {
      return skip(choice.reason, { currentTitle, aiTitle: transcriptTitle.title });
    }
    // XXX: A rename between the read above and this write is lost. Upstream has no
    // compare-and-set for titles, and the window is one storage read.
    await this.agentManager.setTitle(agentId, choice.title);
    this.logger.debug(
      { agentId, currentTitle, title: choice.title },
      "Adopted the Claude ai-title",
    );
  }

  private async learnFirstPromptTitle(agentId: string, state: AgentTitleState): Promise<void> {
    if (state.firstPromptTitleKnown) return;
    const { rows } = await this.agentManager.getTimelinePrompts(agentId);
    const firstPrompt = rows.find((row) => row.item.type === "user_message")?.item;
    if (firstPrompt?.type !== "user_message") {
      this.logger.debug({ agentId }, "Claude ai-title: no first prompt in the timeline yet");
      return;
    }
    const { provisionalTitle } = resolveCreateAgentTitles({ initialPrompt: firstPrompt.text });
    if (provisionalTitle) state.automaticTitles.add(provisionalTitle);
    state.firstPromptTitleKnown = true;
  }
}
