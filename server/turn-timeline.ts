import type { PluginHookContext } from "@getpaseo/plugin/server";

const TIMELINE_TIMEOUT_MS = 3000;

export interface TurnTimelineEntry {
  timestamp: string;
  provider: string;
  seqStart: number;
  seqEnd: number;
  item: unknown;
}

/**
 * Reads the entries of one completed turn from Paseo so the live log carries
 * the actual conversation/tool activity, not just the turn outcome.
 */
export async function readTurnEntries(
  paseo: PluginHookContext["paseo"] | undefined,
  agentId: string,
  turnId: string | null,
): Promise<TurnTimelineEntry[] | null> {
  if (!paseo || !turnId) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const payload = await Promise.race([
      paseo.agents.ref(agentId).timeline.refetch({
        direction: "tail",
        limit: 1,
        wholeTurns: true,
      }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("timed out")), TIMELINE_TIMEOUT_MS);
      }),
    ]);
    const entries = Array.isArray(payload.entries) ? payload.entries : [];
    return entries
      .filter((entry) => entry.turnId === turnId)
      .map((entry) => ({
        timestamp: entry.timestamp,
        provider: entry.provider,
        seqStart: entry.seqStart,
        seqEnd: entry.seqEnd,
        item: entry.item,
      }));
  } catch (error) {
    console.error("[paseo-session-logger] failed to read turn timeline", error);
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}
