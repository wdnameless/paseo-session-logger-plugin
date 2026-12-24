export interface TranscriptMessage {
  role: "user" | "assistant";
  at: string;
  text: string;
}

export interface TranscriptTurn {
  turnId: string | null;
  at: string;
  messages: TranscriptMessage[];
}

interface TimelineEntryLike {
  timestamp?: unknown;
  seqStart?: unknown;
  seqEnd?: unknown;
  item?: unknown;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function extractMessageText(item: Record<string, unknown>): string {
  const raw = item.text;
  if (typeof raw === "string") return raw;
  if (Array.isArray(raw)) {
    return raw
      .map((part) => {
        if (typeof part === "string") return part;
        const record = asRecord(part);
        return typeof record?.text === "string" ? record.text : "";
      })
      .join("");
  }
  return "";
}

/**
 * Pulls the human-visible conversation (user and assistant messages) out of
 * live.jsonl `agent.turn.after` events. Reasoning, tool calls, todos and other
 * technical timeline entries stay in live.jsonl and are not repeated here.
 */
export function extractTranscriptTurns(liveJsonl: string): TranscriptTurn[] {
  const turns: TranscriptTurn[] = [];
  const turnIndex = new Map<string, number>();
  const seenEntries = new Set<string>();
  let anonCounter = 0;

  for (const line of liveJsonl.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let event: Record<string, unknown>;
    try {
      const parsed = asRecord(JSON.parse(trimmed));
      if (!parsed) continue;
      event = parsed;
    } catch {
      continue;
    }
    if (event.type !== "agent.turn.after") continue;
    const entries = Array.isArray(event.entries) ? event.entries : [];
    if (entries.length === 0) continue;
    const turnId = typeof event.turnId === "string" && event.turnId.trim() ? event.turnId : null;
    const turnKey = turnId ? `id:${turnId}` : `anon:${anonCounter++}`;
    let index = turnIndex.get(turnKey);
    if (index === undefined) {
      index = turns.length;
      turnIndex.set(turnKey, index);
      turns.push({
        turnId,
        at: typeof event.at === "string" ? event.at : "",
        messages: [],
      });
    }
    const turn = turns[index]!;

    for (const rawEntry of entries) {
      const entry = asRecord(rawEntry) as TimelineEntryLike | null;
      const item = asRecord(entry?.item);
      if (!entry || !item) continue;
      const role = item.type === "user_message" ? "user" : item.type === "assistant_message" ? "assistant" : null;
      if (!role) continue;
      const text = extractMessageText(item);
      if (!text.trim()) continue;
      const at =
        typeof entry.timestamp === "string"
          ? entry.timestamp
          : typeof event.at === "string"
            ? event.at
            : "";
      const entryKey = [
        turnId ?? "none",
        typeof entry.seqStart === "number" ? entry.seqStart : "?",
        typeof entry.seqEnd === "number" ? entry.seqEnd : "?",
        at,
        role,
      ].join("|");
      if (seenEntries.has(entryKey)) continue;
      seenEntries.add(entryKey);
      turn.messages.push({ role, at, text });
      if (!turn.at && at) turn.at = at;
    }
  }

  return turns.filter((turn) => turn.messages.length > 0);
}

function formatValue(value: unknown): string {
  return typeof value === "string" && value.trim() ? value.trim() : "—";
}

export function buildTranscriptMarkdown(
  summary: Record<string, unknown>,
  turns: TranscriptTurn[],
): string {
  const rawTitle = typeof summary.title === "string" ? summary.title.trim() : "";
  const title = (rawTitle || "Untitled session").replace(/\s+/g, " ");
  const lines: string[] = [`# ${title}`, ""];
  lines.push(`- Session: \`${formatValue(summary.id)}\``);
  lines.push(`- Provider: \`${formatValue(summary.provider)}\``);
  lines.push(`- Workspace: \`${formatValue(summary.workspaceId)}\``);
  lines.push(`- Working directory: \`${formatValue(summary.cwd)}\``);
  lines.push(`- Updated: ${formatValue(summary.updatedAt)}`);
  lines.push("- Raw event stream (technical details, tool calls, reasoning): `live.jsonl`");
  lines.push("", "## Conversation", "");

  if (turns.length === 0) {
    lines.push("_No conversation messages recorded yet._", "");
    return `${lines.join("\n")}`;
  }

  turns.forEach((turn, index) => {
    lines.push(`## Turn ${index + 1}`);
    if (turn.at) lines.push("", `_${turn.at}_`);
    for (const message of turn.messages) {
      lines.push("", `**${message.role === "user" ? "User" : "Assistant"}**${message.at ? ` — ${message.at}` : ""}:`, "");
      lines.push(message.text.trimEnd());
    }
    lines.push("");
  });

  return `${lines.join("\n").trimEnd()}\n`;
}
