import { describe, it, expect } from "vitest";
import { buildTranscriptMarkdown, extractTranscriptTurns } from "./transcript.js";

function eventLine(value: Record<string, unknown>): string {
  return JSON.stringify(value);
}

describe("transcript builder", () => {
  it("extracts only user and assistant text from turn timeline entries", () => {
    const live = [
      eventLine({
        at: "2026-12-23T19:00:00.000Z",
        type: "agent.create",
        sessionId: "session-1",
        title: "Demo session",
      }),
      eventLine({
        at: "2026-12-23T19:01:00.000Z",
        type: "agent.turn.after",
        sessionId: "session-1",
        turnId: "turn-1",
        entries: [
          {
            timestamp: "2026-12-23T19:00:50.000Z",
            seqStart: 1,
            seqEnd: 1,
            item: { type: "user_message", text: "Привет, посмотри проект" },
          },
          {
            timestamp: "2026-12-23T19:00:55.000Z",
            seqStart: 2,
            seqEnd: 2,
            item: { type: "reasoning", text: "internal chain of thought" },
          },
          {
            timestamp: "2026-12-23T19:00:56.000Z",
            seqStart: 3,
            seqEnd: 3,
            item: { type: "tool_call", name: "read", detail: { result: "private tool output" } },
          },
          {
            timestamp: "2026-12-23T19:01:00.000Z",
            seqStart: 4,
            seqEnd: 4,
            item: { type: "assistant_message", text: "Готово: проект проверен." },
          },
        ],
      }),
      eventLine({
        at: "2026-12-23T19:02:00.000Z",
        type: "agent.turn.after",
        sessionId: "session-1",
        turnId: "turn-2",
        entries: [
          {
            timestamp: "2026-12-23T19:01:50.000Z",
            seqStart: 5,
            seqEnd: 5,
            item: { type: "user_message", text: "Второй вопрос" },
          },
          {
            timestamp: "2026-12-23T19:02:00.000Z",
            seqStart: 6,
            seqEnd: 6,
            item: { type: "assistant_message", text: "Второй ответ" },
          },
        ],
      }),
    ].join("\n");

    const turns = extractTranscriptTurns(live);
    expect(turns).toHaveLength(2);
    expect(turns[0]?.messages.map((message) => [message.role, message.text])).toEqual([
      ["user", "Привет, посмотри проект"],
      ["assistant", "Готово: проект проверен."],
    ]);
    expect(turns[1]?.messages.map((message) => message.text)).toEqual([
      "Второй вопрос",
      "Второй ответ",
    ]);

    const markdown = buildTranscriptMarkdown(
      {
        id: "session-1",
        title: "Demo session",
        provider: "omp",
        workspaceId: "ws-1",
        cwd: "C:/work",
        updatedAt: "2026-12-23T19:02:00.000Z",
      },
      turns,
    );
    expect(markdown).toContain("# Demo session");
    expect(markdown).toContain("## Turn 1");
    expect(markdown).toContain("**User** — 2026-12-23T19:00:50.000Z:");
    expect(markdown).toContain("Привет, посмотри проект");
    expect(markdown).toContain("**Assistant** — 2026-12-23T19:01:00.000Z:");
    expect(markdown).toContain("Готово: проект проверен.");
    expect(markdown).toContain("## Turn 2");
    expect(markdown).toContain("Второй ответ");
    expect(markdown).not.toContain("internal chain of thought");
    expect(markdown).not.toContain("private tool output");
  });

  it("does not duplicate repeated timeline entries and handles sessions without messages", () => {
    const entry = {
      timestamp: "2026-12-23T19:00:50.000Z",
      seqStart: 1,
      seqEnd: 1,
      item: { type: "user_message", text: "Один и тот же вопрос" },
    };
    const live = [
      eventLine({
        at: "2026-12-23T19:01:00.000Z",
        type: "agent.turn.after",
        turnId: "turn-1",
        entries: [entry],
      }),
      eventLine({
        at: "2026-12-23T19:01:01.000Z",
        type: "agent.turn.after",
        turnId: "turn-1",
        entries: [entry],
      }),
    ].join("\n");
    const turns = extractTranscriptTurns(live);
    expect(turns).toHaveLength(1);
    expect(turns[0]?.messages).toHaveLength(1);
    expect(turns[0]?.messages[0]?.text).toBe("Один и тот же вопрос");

    const empty = buildTranscriptMarkdown({ id: "session-empty", title: "Empty" }, []);
    expect(empty).toContain("_No conversation messages recorded yet._");
  });
});
