import type { PluginComposer } from "@getpaseo/plugin/client";

/** The fields of an agent profile that the New Agent form takes. */
export interface ProfileSelection {
  provider: string;
  model?: string;
  modeId?: string;
  thinkingOptionId?: string;
}

/**
 * Draft metadata key that marks a composer as done. Its value is the token of the host and app
 * session that the profile was applied for. Metadata is shared by every instance of the item in one
 * composer (toolbar, overflow sheet), and is sent with the created agent.
 */
export const APPLIED_KEY = "ublt.defaultAgentProfile";

/**
 * Whether the composer still needs the profile. A running agent keeps its settings.
 *
 * It does not wait for the form to resolve: the SDK does not expose that, and a client without
 * saved preferences resolves to no provider. It does not need to wait either. The form marks each
 * plugin command as a user choice, and its resolution keeps user choices
 * (`resolveAgentForm` in packages/app/src/provider-selection/resolve-agent-form.ts).
 */
export function needsProfile(composer: PluginComposer, token: string): boolean {
  return composer.context !== "agent" && composer.agent.metadata[APPLIED_KEY] !== token;
}

/**
 * Applies the profile like a user would pick it, then marks the composer. The provider goes first
 * because it resets the model; the model goes before thinking because it resets thinking.
 * Rejects without the mark when the form refuses the provider, so a later call can retry.
 */
export async function applyProfile(
  composer: PluginComposer,
  profile: ProfileSelection,
  token: string,
): Promise<void> {
  await composer.setProvider(profile.provider);
  if (profile.model) await composer.setModel(profile.model);
  if (profile.modeId) await composer.setMode(profile.modeId);
  if (profile.thinkingOptionId) await composer.setThinking(profile.thinkingOptionId);
  await composer.setMetadata({ [APPLIED_KEY]: token });
}

/**
 * How many times to try a profile on one composer and host. With the retry interval of about 1 s,
 * it covers a host that still loads its providers after a daemon restart (seen: more than 4 s).
 * After that, the plugin takes the provider as missing on the host, such as disabled.
 */
export const MAX_ATTEMPTS = 30;

/** What to report after the given count of failed tries, so a missing provider logs at most twice. */
export function failureReport(failures: number): "warn" | "quiet" | "give-up" {
  if (failures >= MAX_ATTEMPTS) return "give-up";
  return failures === 1 ? "warn" : "quiet";
}
