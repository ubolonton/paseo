import { getPaseoClient, useComposer, type PluginComposerItemProps } from "@getpaseo/plugin/client";
import { useEffect, useRef, useState } from "react";
import {
  MAX_ATTEMPTS,
  applyProfile,
  failureReport,
  needsProfile,
  type ProfileSelection,
} from "./apply.js";

// Tells this app session's marks from those that a persisted draft kept from an earlier session.
// The form forgets its selection on a restart, so the profile must apply again.
const SESSION = Math.random().toString(36).slice(2);

/** The first agent profile of the host, or null when it has none or it is not loaded yet. */
function useFirstProfile(hostId: string, enabled: boolean): ProfileSelection | null {
  const [profile, setProfile] = useState<ProfileSelection | null>(null);
  useEffect(() => {
    if (!enabled) return undefined;
    let cancelled = false;
    async function load() {
      const { config } = await getPaseoClient(hostId).config.get();
      if (!cancelled) setProfile(config.agentProfiles?.[0] ?? null);
    }
    load().catch((error: unknown) => {
      console.warn(`[default-agent-profile] Cannot read the profiles of ${hostId}`, error);
    });
    return () => {
      cancelled = true;
    };
  }, [hostId, enabled]);
  return profile;
}

// How long to wait before the next try when the form refuses the provider, such as while the host
// still loads it. A form without a provider may not change until the user acts, so a timer retries.
const RETRY_MS = 1000;

/** Failed tries of one profile with one token. Another token or profile starts from zero. */
interface Failures {
  token: string;
  profile: ProfileSelection | null;
  count: number;
}

/** Renders nothing. Starts a new agent's composer from the host's first agent profile, once. */
export function DefaultAgentProfile({ host }: PluginComposerItemProps) {
  const composer = useComposer();
  const profile = useFirstProfile(host.id, composer.context !== "agent");
  const token = `${host.id}:${SESSION}`;
  const applying = useRef(false);
  const [failures, setFailures] = useState<Failures>({ token, profile, count: 0 });
  const failed = failures.token === token && failures.profile === profile ? failures.count : 0;

  useEffect(() => {
    if (!profile || applying.current || failed >= MAX_ATTEMPTS) return undefined;
    if (!needsProfile(composer, token)) return undefined;
    const current = profile;
    async function apply() {
      applying.current = true;
      try {
        await applyProfile(composer, current, token);
      } catch (error) {
        const count = failed + 1;
        const report = failureReport(count);
        if (report === "warn") {
          console.warn("[default-agent-profile] Cannot apply the profile, will retry", error);
        } else if (report === "give-up") {
          console.warn(
            `[default-agent-profile] Gave up on the profile with provider "${current.provider}" after ${count} tries`,
            error,
          );
        }
        setFailures({ token, profile: current, count });
      } finally {
        applying.current = false;
      }
    }
    // On a host change, the form resets itself from the saved preferences in an effect of the
    // same commit, which runs after this child's effect. Wait for it. After a failure, the new count
    // runs this effect again, so the delay paces the retries.
    const timer = setTimeout(() => void apply(), failed === 0 ? 0 : RETRY_MS);
    return () => clearTimeout(timer);
  }, [composer, profile, token, failed]);

  return null;
}
