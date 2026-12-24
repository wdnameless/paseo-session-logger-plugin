import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { SessionLogger } from "./session-logger.js";

describe("SessionLogger", () => {
  const testLogDir = path.join(process.cwd(), "test-session-logs");
  const originalLogDir = process.env.PASEO_LOG_DIR;

  beforeEach(async () => {
    process.env.PASEO_LOG_DIR = testLogDir;
    await fs.rm(testLogDir, { recursive: true, force: true });
  });

  afterEach(async () => {
    if (originalLogDir === undefined) {
      delete process.env.PASEO_LOG_DIR;
    } else {
      process.env.PASEO_LOG_DIR = originalLogDir;
    }
    await fs.rm(testLogDir, { recursive: true, force: true });
  });

  it("should create log directory on activation", async () => {
    const logger = new SessionLogger();
    await logger.activate();
    const dirExists = await fs.stat(testLogDir).catch(() => null);
    expect(dirExists?.isDirectory()).toBe(true);
  });

  it("uses PASEO_LOG_DIR as the log directory", () => {
    const logger = new SessionLogger();
    expect(logger.getLogDir()).toBe(testLogDir);
  });

  it("should save session to JSON file on session end", async () => {
    const logger = new SessionLogger();
    await logger.activate();

    await logger.onSessionEnd({
      id: "test-session-123",
      status: "completed",
    });

    const files = await fs.readdir(testLogDir);
    const logFile = files.find((f) => f.startsWith("session-test-session-123"));
    expect(logFile).toBeDefined();

    if (logFile) {
      const content = await fs.readFile(path.join(testLogDir, logFile), "utf-8");
      const parsed = JSON.parse(content);
      expect(parsed.id).toBe("test-session-123");
      expect(parsed.status).toBe("completed");
    }
  });

  it("should not save session when disabled", async () => {
    const logger = new SessionLogger();
    await logger.activate();
    logger.setEnabled(false);

    await logger.onSessionEnd({
      id: "test-session-disabled",
      status: "completed",
    });

    const files = await fs.readdir(testLogDir).catch(() => []);
    const logFile = files.find((f) => f.startsWith("session-test-session-disabled"));
    expect(logFile).toBeUndefined();
  });

  it("should rotate logs when enabled and limit exceeded", async () => {
    const logger = new SessionLogger({ rotateLogs: true, maxLogFiles: 2 });
    await logger.activate();

    for (let i = 1; i <= 3; i++) {
      await logger.onSessionEnd({ id: `session-${i}`, status: "completed" });
      // Wait slightly to ensure different timestamps
      await new Promise((r) => setTimeout(r, 20));
    }

    const files = await fs.readdir(testLogDir);
    const logFiles = files.filter((f) => f.startsWith("session-"));
    expect(logFiles.length).toBeLessThanOrEqual(2);
    expect(logger.getStatus().savedCount).toBe(logFiles.length);
  });

  it("should sanitize session ids used in file names", async () => {
    const logger = new SessionLogger();
    await logger.onSessionEnd({ id: "../../escape" });

    const files = await fs.readdir(testLogDir);
    expect(files.some((f) => f.includes(".."))).toBe(false);
    expect(files.some((f) => f.includes("/"))).toBe(false);
    expect(files.some((f) => f.startsWith("session-______escape-"))).toBe(true);
  });

  it("reports saved sessions, workspaces, and per-session state in status", async () => {
    const logger = new SessionLogger();
    await logger.activate();

    await logger.onSessionEnd({ id: "agent-a", workspaceId: "ws-1", event: "agent.close" });
    await new Promise((r) => setTimeout(r, 5));
    await logger.onSessionEnd({ id: "agent-b", workspaceId: "ws-2", event: "agent.archive" });

    const status = logger.getStatus("agent-a");
    expect(status.savedCount).toBe(2);
    expect(status.savedByWorkspace).toEqual({ "ws-1": 1, "ws-2": 1 });
    expect(status.lastSavedAt).not.toBeNull();
    expect(status.session).toMatchObject({
      agentId: "agent-a",
      saved: true,
    });
    expect(status.session?.file).toContain("session-agent-a-");

    const unknown = logger.getStatus("agent-missing");
    expect(unknown.session).toEqual({
      agentId: "agent-missing",
      saved: false,
      savedAt: null,
      file: null,
    });
  });

  it("appends live.jsonl events and session.json summary in a folder per session", async () => {
    const logger = new SessionLogger({ sessions: { "agent-live": { enabled: true } } });
    await logger.activate();
    const agent = {
      id: "agent-live",
      workspaceId: "ws-live",
      parentAgentId: null,
      provider: "opencode",
      title: "Live session",
      cwd: "C:/work",
      background: false,
      metadata: {},
    };

    await logger.recordSessionEvent(agent, "agent.create");
    await logger.recordSessionEvent(agent, "agent.turn.before", { turnId: "t1" });
    await logger.recordSessionEvent(agent, "agent.turn.after", {
      turnId: "t1",
      outcome: { kind: "completed" },
      entries: [
        {
          timestamp: "2026-12-22T10:00:00.000Z",
          provider: "opencode",
          seqStart: 1,
          seqEnd: 1,
          item: { type: "user_message", text: "hello live" },
        },
      ],
    });

    const liveFile = path.join(testLogDir, "Live session", "live.jsonl");
    const lines = (await fs.readFile(liveFile, "utf-8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(lines.map((line) => line.type)).toEqual([
      "agent.create",
      "agent.turn.before",
      "agent.turn.after",
    ]);
    expect(lines[2].entries[0].item.text).toBe("hello live");

    const summary = JSON.parse(
      await fs.readFile(path.join(testLogDir, "Live session", "session.json"), "utf-8"),
    );
    expect(summary).toMatchObject({
      id: "agent-live",
      workspaceId: "ws-live",
      title: "Live session",
      eventCount: 3,
      lastEvent: "agent.turn.after",
      lastTurnId: "t1",
      lastOutcome: { kind: "completed" },
      liveLog: "live.jsonl",
      transcript: "transcript.md",
    });
    const transcript = await fs.readFile(
      path.join(testLogDir, "Live session", "transcript.md"),
      "utf-8",
    );
    expect(transcript).toContain("# Live session");
    expect(transcript).toContain("**User**");
    expect(transcript).toContain("hello live");
    expect(transcript).not.toContain("reasoning inside");
    expect(logger.getStatus("agent-live").savedCount).toBe(1);

    const reloaded = new SessionLogger();
    await reloaded.activate();
    const status = reloaded.getStatus("agent-live");
    expect(status.savedCount).toBe(1);
    expect(status.savedByWorkspace).toEqual({ "ws-live": 1 });
    expect(status.session).toMatchObject({ agentId: "agent-live", saved: true, file: liveFile });
  });

  it("rotates session folders when rotation is enabled", async () => {
    const logger = new SessionLogger({
      rotateLogs: true,
      maxLogFiles: 2,
      sessions: {
        "folder-1": { enabled: true },
        "folder-2": { enabled: true },
        "folder-3": { enabled: true },
      },
    });
    await logger.activate();

    for (let i = 1; i <= 3; i++) {
      await logger.recordSessionEvent(
        { id: `folder-${i}`, workspaceId: "ws-r", title: `Folder ${i}` },
        "agent.create",
      );
      await new Promise((r) => setTimeout(r, 20));
    }

    const dirs = (await fs.readdir(testLogDir, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
    expect(dirs).toHaveLength(2);
    expect(dirs).not.toContain("Folder 1");
    expect(dirs).toEqual(expect.arrayContaining(["Folder 2", "Folder 3"]));
    expect(logger.getStatus().savedCount).toBe(2);
  });

  it("names folders after session titles, sanitizes unsafe characters, and suffixes collisions", async () => {
    const logger = new SessionLogger({
      sessions: {
        "uuid-one": { enabled: true },
        "uuid-two": { enabled: true },
        "uuid-three": { enabled: true },
      },
    });
    await logger.activate();
    const title = "Привет: мир / тест?";
    await logger.recordSessionEvent({ id: "uuid-one", title }, "agent.create");
    await logger.recordSessionEvent({ id: "uuid-two", title }, "agent.create");
    await logger.recordSessionEvent({ id: "uuid-three", title: "CON" }, "agent.create");

    const firstDir = path.join(testLogDir, "Привет - мир - тест");
    const secondDir = path.join(testLogDir, "Привет - мир - тест (2)");
    expect((await fs.stat(path.join(firstDir, "live.jsonl"))).isFile()).toBe(true);
    expect((await fs.stat(path.join(secondDir, "live.jsonl"))).isFile()).toBe(true);
    expect((await fs.stat(path.join(testLogDir, "Session CON", "live.jsonl"))).isFile()).toBe(true);
    expect(
      logger.listSessions().find((session) => session.id === "uuid-two")?.logDir,
    ).toBe(secondDir);
    expect(await fs.stat(path.join(testLogDir, "uuid-one")).catch(() => null)).toBeNull();
  });

  it("renames existing id-named folders to the session title and follows title changes", async () => {
    const legacyId = "legacy-uuid-0001";
    const legacyDir = path.join(testLogDir, legacyId);
    await fs.mkdir(legacyDir, { recursive: true });
    await fs.writeFile(
      path.join(legacyDir, "session.json"),
      JSON.stringify({ id: legacyId, title: "Old title", directory: legacyDir }, null, 2),
      "utf-8",
    );
    await fs.writeFile(
      path.join(legacyDir, "live.jsonl"),
      `${JSON.stringify({ type: "agent.create", sessionId: legacyId })}\n`,
      "utf-8",
    );

    const logger = new SessionLogger({ sessions: { [legacyId]: { enabled: true } } });
    await logger.activate();

    const migratedDir = path.join(testLogDir, "Old title");
    expect(await fs.stat(legacyDir).catch(() => null)).toBeNull();
    expect((await fs.stat(path.join(migratedDir, "live.jsonl"))).isFile()).toBe(true);
    const migratedSummary = JSON.parse(
      await fs.readFile(path.join(migratedDir, "session.json"), "utf-8"),
    );
    expect(migratedSummary).toMatchObject({ id: legacyId, directory: migratedDir });

    await logger.recordSessionEvent(
      { id: legacyId, title: "New title", workspaceId: "ws-1" },
      "agent.turn.before",
      { turnId: "t-1" },
    );
    const renamedDir = path.join(testLogDir, "New title");
    expect(await fs.stat(migratedDir).catch(() => null)).toBeNull();
    const lines = (await fs.readFile(path.join(renamedDir, "live.jsonl"), "utf-8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(lines.map((line) => line.type)).toEqual(["agent.create", "agent.turn.before"]);
    const summary = JSON.parse(
      await fs.readFile(path.join(renamedDir, "session.json"), "utf-8"),
    );
    expect(summary).toMatchObject({ id: legacyId, title: "New title", directory: renamedDir });
  });

  it("fetches missing titles from Paseo and renames folders that were stored by id", async () => {
    const legacyId = "9f2c5e8a-legacy";
    const legacyDir = path.join(testLogDir, legacyId);
    await fs.mkdir(legacyDir, { recursive: true });
    await fs.writeFile(
      path.join(legacyDir, "session.json"),
      JSON.stringify({ id: legacyId, title: null, directory: legacyDir }, null, 2),
      "utf-8",
    );
    await fs.writeFile(path.join(legacyDir, "live.jsonl"), "{}\n", "utf-8");

    const logger = new SessionLogger();
    await logger.activate();
    const paseo = {
      agents: {
        list: async () => ({
          entries: [
            { agent: { id: legacyId, title: "Fetched: session title" } },
            { agent: { id: "unrelated-agent", title: "Unrelated" } },
          ],
        }),
      },
    };
    await logger.syncTitlesFromPaseo(paseo);

    const renamedDir = path.join(testLogDir, "Fetched - session title");
    expect(await fs.stat(legacyDir).catch(() => null)).toBeNull();
    expect((await fs.stat(path.join(renamedDir, "live.jsonl"))).isFile()).toBe(true);
    expect(logger.listSessions().some((session) => session.id === "unrelated-agent")).toBe(false);
  });

  it("keeps sessions off by default and routes enabled sessions to custom folders", async () => {
    const customDir = path.join(process.cwd(), "test-session-logs-custom");
    await fs.rm(customDir, { recursive: true, force: true });
    try {
      const agentCustom = {
        id: "agent-custom",
        workspaceId: "ws-2",
        title: "Custom",
        provider: "codex",
      };
      const logger = new SessionLogger({
        sessions: { "agent-custom": { logDir: customDir } },
      });
      await logger.activate();

      // Default for every session is off until switched on.
      await logger.recordSessionEvent(
        { id: "agent-default", workspaceId: "ws-1" },
        "agent.create",
      );
      await logger.recordSessionEvent(agentCustom, "agent.create");
      expect(await fs.stat(path.join(testLogDir, "agent-default")).catch(() => null)).toBeNull();
      expect(await fs.stat(customDir).catch(() => null)).toBeNull();

      await logger.applySessionOverrides({
        "agent-off": { enabled: false },
        "agent-custom": { enabled: true, logDir: customDir },
      });
      await logger.recordSessionEvent(
        { id: "agent-off", workspaceId: "ws-1", title: "Off", provider: "opencode" },
        "agent.create",
      );
      expect(await fs.stat(path.join(testLogDir, "Off")).catch(() => null)).toBeNull();

      await logger.recordSessionEvent(agentCustom, "agent.create");
      const customLive = path.join(customDir, "live.jsonl");
      expect((await fs.stat(customLive)).isFile()).toBe(true);
      expect(await fs.stat(path.join(testLogDir, "Custom")).catch(() => null)).toBeNull();
      const summary = JSON.parse(await fs.readFile(path.join(customDir, "session.json"), "utf-8"));
      expect(summary).toMatchObject({ id: "agent-custom", directory: customDir, title: "Custom" });

      // The master switch pauses even enabled sessions.
      logger.setEnabled(false);
      const beforeLines = (await fs.readFile(customLive, "utf-8")).trim().split("\n");
      await logger.recordSessionEvent(agentCustom, "agent.close");
      const afterLines = (await fs.readFile(customLive, "utf-8")).trim().split("\n");
      expect(afterLines).toHaveLength(beforeLines.length);
      expect(logger.listSessions().find((s) => s.id === "agent-custom")).toMatchObject({
        enabled: false,
        overrideEnabled: true,
        logDir: customDir,
        customLogDir: customDir,
        hasLog: true,
      });

      // Master back on: the enabled session logs, off/default sessions stay off.
      logger.setEnabled(true);
      await logger.recordSessionEvent(agentCustom, "agent.close");
      expect((await fs.readFile(customLive, "utf-8")).trim().split("\n")).toHaveLength(
        beforeLines.length + 1,
      );
      await logger.recordSessionEvent({ id: "agent-default", workspaceId: "ws-1" }, "agent.close");
      expect(await fs.stat(path.join(testLogDir, "agent-default")).catch(() => null)).toBeNull();

      const sessions = logger.listSessions();
      expect(sessions.find((session) => session.id === "agent-off")).toMatchObject({
        enabled: false,
        overrideEnabled: false,
        hasLog: false,
      });
      expect(sessions.find((session) => session.id === "agent-default")).toMatchObject({
        enabled: false,
        overrideEnabled: null,
        hasLog: false,
      });

      const reloaded = new SessionLogger({
        sessions: { "agent-custom": { enabled: true, logDir: customDir } },
      });
      await reloaded.activate();
      const status = reloaded.getStatus("agent-custom");
      expect(status.savedCount).toBe(1);
      expect(status.savedByWorkspace).toEqual({ "ws-2": 1 });
      expect(status.session?.file).toBe(customLive);
      expect(reloaded.isSessionEnabled("agent-custom")).toBe(true);
      expect(reloaded.isSessionEnabled("agent-never-toggled")).toBe(false);
    } finally {
      await fs.rm(customDir, { recursive: true, force: true });
    }
  });

  it("backfills transcript.md for existing logs on activation", async () => {
    const dir = path.join(testLogDir, "Old session");
    await fs.mkdir(dir, { recursive: true });
    const events = [
      {
        at: "2026-12-23T19:00:00.000Z",
        type: "agent.create",
        sessionId: "old-agent",
        title: "Old session",
      },
      {
        at: "2026-12-23T19:01:00.000Z",
        type: "agent.turn.after",
        sessionId: "old-agent",
        turnId: "turn-old",
        entries: [
          {
            timestamp: "2026-12-23T19:00:50.000Z",
            seqStart: 1,
            seqEnd: 1,
            item: { type: "user_message", text: "Старый вопрос" },
          },
          {
            timestamp: "2026-12-23T19:00:55.000Z",
            seqStart: 2,
            seqEnd: 2,
            item: { type: "reasoning", text: "technical only" },
          },
          {
            timestamp: "2026-12-23T19:01:00.000Z",
            seqStart: 3,
            seqEnd: 3,
            item: { type: "assistant_message", text: "Старый ответ ассистента" },
          },
        ],
      },
    ];
    await fs.writeFile(
      path.join(dir, "live.jsonl"),
      `${events.map((event) => JSON.stringify(event)).join("\n")}\n`,
      "utf-8",
    );
    await fs.writeFile(
      path.join(dir, "session.json"),
      JSON.stringify(
        {
          id: "old-agent",
          title: "Old session",
          liveLog: "live.jsonl",
          updatedAt: "2026-12-23T19:01:00.000Z",
        },
        null,
        2,
      ),
      "utf-8",
    );

    const logger = new SessionLogger();
    await logger.activate();

    const transcript = await fs.readFile(path.join(dir, "transcript.md"), "utf-8");
    expect(transcript).toContain("# Old session");
    expect(transcript).toContain("Старый вопрос");
    expect(transcript).toContain("Старый ответ ассистента");
    expect(transcript).not.toContain("technical only");
    const summary = JSON.parse(await fs.readFile(path.join(dir, "session.json"), "utf-8"));
    expect(summary.transcript).toBe("transcript.md");
  });

  it("rescans the new folder after useLogDir", async () => {
    const first = new SessionLogger();
    await first.activate();
    await first.onSessionEnd({ id: "stored-agent", workspaceId: "ws-1" });

    const otherDir = path.join(process.cwd(), "test-session-logs-moved");
    await fs.rm(otherDir, { recursive: true, force: true });
    try {
      const logger = new SessionLogger({ logDir: otherDir });
      await logger.activate();
      expect(logger.getStatus().savedCount).toBe(0);

      await logger.useLogDir(testLogDir);
      const status = logger.getStatus("stored-agent");
      expect(status.logDir).toBe(testLogDir);
      expect(status.savedCount).toBe(1);
      expect(status.session?.saved).toBe(true);
    } finally {
      await fs.rm(otherDir, { recursive: true, force: true });
    }
  });
});
