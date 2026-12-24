import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import contribute from "../index.server.js";
import {
  getLoggerSessions,
  getLoggerStatus,
  resetLoggerLogDir,
  resetSessionLoggerLogDir,
  setLoggerEnabled,
  setLoggerLogDir,
  setSessionLoggerEnabled,
  setSessionLoggerLogDir,
} from "../shared/session-logger.js";
import { configFilePath, saveConfig } from "./config-store.js";

type HookHandler = (payload: any, context: any) => Promise<void> | void;
type RpcHandler = (input: any, context: any) => Promise<any> | any;
interface ContractLike {
  name: string;
}

function createFakeServer() {
  const hooks = new Map<string, HookHandler>();
  const rpcs = new Map<string, RpcHandler>();
  const removed: string[] = [];
  const server = {
    addHook: (name: string, handler: HookHandler) => {
      hooks.set(name, handler);
      return () => {
        removed.push(name);
      };
    },
    handle: (contract: ContractLike, handler: RpcHandler) => {
      rpcs.set(contract.name, handler);
    },
  } as unknown as PluginServerContext;
  return { server, hooks, rpcs, removed };
}

async function callRpc(rpcs: Map<string, RpcHandler>, contract: ContractLike, input: unknown) {
  const handler = rpcs.get(contract.name);
  if (!handler) throw new Error(`Missing RPC handler: ${contract.name}`);
  return handler(input, { paseo: {} });
}

function fakePaseo(entriesByAgent: Record<string, unknown[]>) {
  return {
    agents: {
      ref: (agentId: string) => ({
        timeline: {
          refetch: async () => ({ entries: entriesByAgent[agentId] ?? [] }),
        },
      }),
    },
  };
}

function makeAgent(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    workspaceId: "ws-1",
    parentAgentId: null,
    provider: "opencode",
    cwd: "C:/work",
    title: id,
    background: false,
    metadata: {},
    ...overrides,
  };
}

async function readLiveEvents(logDir: string, agentId: string) {
  const raw = await fs.readFile(path.join(logDir, agentId, "live.jsonl"), "utf-8");
  return raw
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
}

async function readSummary(logDir: string, agentId: string) {
  return JSON.parse(await fs.readFile(path.join(logDir, agentId, "session.json"), "utf-8"));
}

const testRoot = path.join(process.cwd(), "test-plugin-home");
const hookLogDir = path.join(process.cwd(), "test-session-logs-contribute");

describe("paseo-session-logger server entry", () => {
  const originalLogDir = process.env.PASEO_LOG_DIR;
  const originalHome = process.env.PASEO_HOME;

  beforeEach(async () => {
    process.env.PASEO_HOME = testRoot;
    await fs.rm(testRoot, { recursive: true, force: true });
    await fs.rm(hookLogDir, { recursive: true, force: true });
  });

  afterEach(async () => {
    if (originalLogDir === undefined) delete process.env.PASEO_LOG_DIR;
    else process.env.PASEO_LOG_DIR = originalLogDir;
    if (originalHome === undefined) delete process.env.PASEO_HOME;
    else process.env.PASEO_HOME = originalHome;
    await fs.rm(testRoot, { recursive: true, force: true });
    await fs.rm(hookLogDir, { recursive: true, force: true });
  });

  it("writes live.jsonl and session.json per enabled session with turn timeline entries", async () => {
    process.env.PASEO_LOG_DIR = hookLogDir;
    const { server, hooks, rpcs, removed } = createFakeServer();
    const dispose = contribute(server);

    expect(hooks.has("agent.create.after")).toBe(true);
    expect(hooks.has("agent.turn.before")).toBe(true);
    expect(hooks.has("agent.turn.after")).toBe(true);
    expect(hooks.has("agent.close.after")).toBe(true);
    expect(hooks.has("agent.archive.after")).toBe(true);
    expect(rpcs.has("logger.status")).toBe(true);
    expect(rpcs.has("logger.set-enabled")).toBe(true);
    expect(rpcs.has("logger.set-log-dir")).toBe(true);
    expect(rpcs.has("logger.reset-log-dir")).toBe(true);
    expect(rpcs.has("logger.sessions")).toBe(true);
    expect(rpcs.has("logger.set-session-enabled")).toBe(true);
    expect(rpcs.has("logger.set-session-log-dir")).toBe(true);
    expect(rpcs.has("logger.reset-session-log-dir")).toBe(true);

    const agent = makeAgent("agent-123", {
      cwd: "C:/tmp/project",
      title: "Demo agent",
    });
    const paseo = fakePaseo({
      "agent-123": [
        {
          provider: "opencode",
          turnId: "turn-1",
          timestamp: "2026-12-22T10:00:00.000Z",
          seqStart: 1,
          seqEnd: 1,
          item: { type: "user_message", text: "hello" },
        },
        {
          provider: "opencode",
          turnId: "turn-0",
          timestamp: "2026-12-22T09:00:00.000Z",
          seqStart: 0,
          seqEnd: 0,
          item: { type: "user_message", text: "older turn" },
        },
        {
          provider: "opencode",
          turnId: "turn-1",
          timestamp: "2026-12-22T10:00:05.000Z",
          seqStart: 2,
          seqEnd: 2,
          item: { type: "assistant_message", text: "hi there" },
        },
      ],
    });

    await callRpc(rpcs, setSessionLoggerEnabled, { sessionId: "agent-123", enabled: true });
    await hooks.get("agent.create.after")?.({ agent }, {});
    await hooks.get("agent.turn.before")?.({ agent, turnId: "turn-1" }, {});
    await hooks.get("agent.turn.after")?.(
      { agent, turnId: "turn-1", outcome: { kind: "completed" } },
      { paseo },
    );
    await hooks.get("agent.close.after")?.({ agent }, {});

    const events = await readLiveEvents(hookLogDir, "Demo agent");
    expect(events.map((e: { type: string }) => e.type)).toEqual([
      "agent.create",
      "agent.turn.before",
      "agent.turn.after",
      "agent.close",
    ]);
    expect(events[1]).toMatchObject({ sessionId: "agent-123", turnId: "turn-1" });
    expect(events[2]).toMatchObject({
      sessionId: "agent-123",
      turnId: "turn-1",
      outcome: { kind: "completed" },
    });
    expect(events[2].entries).toHaveLength(2);
    expect(events[2].entries.map((e: { item: { text: string } }) => e.item.text)).toEqual([
      "hello",
      "hi there",
    ]);
    expect(events[3]).toMatchObject({ type: "agent.close", sessionId: "agent-123" });

    const summary = await readSummary(hookLogDir, "Demo agent");
    expect(summary).toMatchObject({
      id: "agent-123",
      workspaceId: "ws-1",
      provider: "opencode",
      title: "Demo agent",
      lastEvent: "agent.close",
      eventCount: 4,
      liveLog: "live.jsonl",
      lastTurnId: "turn-1",
      lastOutcome: { kind: "completed" },
    });
    expect(summary.firstSeenAt).toBe(events[0].at);
    expect(typeof summary.closedAt).toBe("string");

    const status = await callRpc(rpcs, getLoggerStatus, { agentId: "agent-123" });
    expect(status.savedCount).toBe(1);
    expect(status.savedByWorkspace).toEqual({ "ws-1": 1 });
    expect(status.session).toMatchObject({ agentId: "agent-123", saved: true });
    expect(status.session?.file).toBe(path.join(hookLogDir, "Demo agent", "live.jsonl"));

    await dispose();
    expect(removed).toEqual([
      "agent.turn.before",
      "agent.create.after",
      "agent.turn.after",
      "agent.close.after",
      "agent.archive.after",
    ]);
  });

  it("logs an archive event into the session folder with the archive timestamp", async () => {
    process.env.PASEO_LOG_DIR = hookLogDir;
    const { server, hooks, rpcs } = createFakeServer();
    const dispose = contribute(server);
    await callRpc(rpcs, setSessionLoggerEnabled, { sessionId: "agent-456", enabled: true });

    await hooks.get("agent.archive.after")?.(
      {
        agent: makeAgent("agent-456", { workspaceId: null, cwd: "/work", title: null }),
        archivedAt: "2026-12-19T00:00:00.000Z",
      },
      {},
    );

    const events = await readLiveEvents(hookLogDir, "Session agent-45");
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: "agent.archive",
      sessionId: "agent-456",
      archivedAt: "2026-12-19T00:00:00.000Z",
    });
    const summary = await readSummary(hookLogDir, "Session agent-45");
    expect(summary.archivedAt).toBe("2026-12-19T00:00:00.000Z");
    expect(summary.eventCount).toBe(1);
    await dispose();
  });

  it("reports default status and updates the global log folder over RPC", async () => {
    delete process.env.PASEO_LOG_DIR;
    process.env.PASEO_HOME = testRoot;
    const { server, hooks, rpcs } = createFakeServer();
    const dispose = contribute(server);

    const defaultDir = path.join(testRoot, "plugin-data", "paseo-session-logger", "session-logs");
    const initial = await callRpc(rpcs, getLoggerStatus, {});
    expect(initial.logDir).toBe(defaultDir);
    expect(initial.configuredLogDir).toBe("");
    expect(initial.defaultLogDir).toBe(defaultDir);
    expect(initial.enabled).toBe(true);

    const customDir = path.join(testRoot, "custom-logs");
    const updated = await callRpc(rpcs, setLoggerLogDir, { logDir: customDir });
    expect(updated.logDir).toBe(customDir);
    expect(updated.configuredLogDir).toBe(customDir);
    expect((await fs.stat(customDir)).isDirectory()).toBe(true);
    expect(JSON.parse(await fs.readFile(configFilePath(), "utf-8"))).toEqual({ logDir: customDir });

    await callRpc(rpcs, setSessionLoggerEnabled, { sessionId: "agent-777", enabled: true });
    await hooks.get("agent.close.after")?.({ agent: makeAgent("agent-777") }, {});
    expect((await fs.stat(path.join(customDir, "agent-777", "live.jsonl"))).isFile()).toBe(true);
    expect(await fs.readdir(defaultDir).catch(() => [])).toEqual([]);

    const withAgent = await callRpc(rpcs, getLoggerStatus, { agentId: "agent-777" });
    expect(withAgent.session?.saved).toBe(true);
    expect(withAgent.savedCount).toBe(1);

    const reset = await callRpc(rpcs, resetLoggerLogDir, {});
    expect(reset.logDir).toBe(defaultDir);
    expect(reset.configuredLogDir).toBe("");
    expect(reset.savedCount).toBe(0);
    expect(JSON.parse(await fs.readFile(configFilePath(), "utf-8"))).toEqual({
      sessions: { "agent-777": { enabled: true } },
    });
    await dispose();
  });

  it("rejects relative paths and keeps the stored folder unchanged", async () => {
    delete process.env.PASEO_LOG_DIR;
    process.env.PASEO_HOME = testRoot;
    const { server, rpcs } = createFakeServer();
    const dispose = contribute(server);

    const customDir = path.join(testRoot, "valid-logs");
    await callRpc(rpcs, setLoggerLogDir, { logDir: customDir });
    await expect(
      callRpc(rpcs, setLoggerLogDir, { logDir: "relative/logs" }),
    ).rejects.toThrow(/absolute/i);

    const status = await callRpc(rpcs, getLoggerStatus, {});
    expect(status.logDir).toBe(customDir);
    expect(status.configuredLogDir).toBe(customDir);
    await dispose();
  });

  it("keeps sessions off by default and toggles them per session independently", async () => {
    delete process.env.PASEO_LOG_DIR;
    process.env.PASEO_HOME = testRoot;
    const { server, hooks, rpcs } = createFakeServer();
    const dispose = contribute(server);

    const defaultDir = path.join(testRoot, "plugin-data", "paseo-session-logger", "session-logs");
    const agentA = makeAgent("agent-a");
    const agentB = makeAgent("agent-b");

    // Nothing is written for a session the user never turned on.
    await hooks.get("agent.close.after")?.({ agent: agentA }, {});
    expect(await fs.stat(path.join(defaultDir, "agent-a")).catch(() => null)).toBeNull();
    const beforeToggle = await callRpc(rpcs, getLoggerSessions, {});
    expect(beforeToggle.sessions.find((s: { id: string }) => s.id === "agent-a")).toMatchObject({
      id: "agent-a",
      enabled: false,
      overrideEnabled: null,
      hasLog: false,
    });

    // Turning this session on writes its own log.
    const toggledOn = await callRpc(rpcs, setSessionLoggerEnabled, {
      sessionId: "agent-a",
      enabled: true,
    });
    expect(toggledOn.sessions.find((s: { id: string }) => s.id === "agent-a")).toMatchObject({
      enabled: true,
      overrideEnabled: true,
    });
    await hooks.get("agent.close.after")?.({ agent: agentA }, {});
    expect((await fs.stat(path.join(defaultDir, "agent-a", "live.jsonl"))).isFile()).toBe(true);

    // Another session that was never toggled stays off.
    await hooks.get("agent.close.after")?.({ agent: agentB }, {});
    expect(await fs.stat(path.join(defaultDir, "agent-b")).catch(() => null)).toBeNull();

    // The master switch pauses even the enabled session.
    await callRpc(rpcs, setLoggerEnabled, { enabled: false });
    const linesBefore = (await fs.readFile(path.join(defaultDir, "agent-a", "live.jsonl"), "utf-8"))
      .trim()
      .split("\n");
    await hooks.get("agent.close.after")?.({ agent: agentA }, {});
    const linesAfter = (await fs.readFile(path.join(defaultDir, "agent-a", "live.jsonl"), "utf-8"))
      .trim()
      .split("\n");
    expect(linesAfter).toHaveLength(linesBefore.length);

    // Turning on any session also re-arms the master switch.
    const bOn = await callRpc(rpcs, setSessionLoggerEnabled, {
      sessionId: "agent-b",
      enabled: true,
    });
    expect(bOn.sessions.find((s: { id: string }) => s.id === "agent-b")).toMatchObject({
      enabled: true,
      overrideEnabled: true,
    });
    await hooks.get("agent.close.after")?.({ agent: agentB }, {});
    expect((await fs.stat(path.join(defaultDir, "agent-b", "live.jsonl"))).isFile()).toBe(true);

    // Turning the session off stops it; clearing the switch keeps it off by default.
    await callRpc(rpcs, setSessionLoggerEnabled, { sessionId: "agent-a", enabled: false });
    const countBeforeOff = (
      await fs.readFile(path.join(defaultDir, "agent-a", "live.jsonl"), "utf-8")
    )
      .trim()
      .split("\n").length;
    await hooks.get("agent.close.after")?.({ agent: agentA }, {});
    expect(
      (await fs.readFile(path.join(defaultDir, "agent-a", "live.jsonl"), "utf-8"))
        .trim()
        .split("\n").length,
    ).toBe(countBeforeOff);

    const cleared = await callRpc(rpcs, setSessionLoggerEnabled, {
      sessionId: "agent-a",
      enabled: null,
    });
    expect(cleared.sessions.find((s: { id: string }) => s.id === "agent-a")).toMatchObject({
      enabled: false,
      overrideEnabled: null,
    });

    const savedConfig = JSON.parse(await fs.readFile(configFilePath(), "utf-8"));
    expect(savedConfig).toEqual({
      enabled: true,
      sessions: { "agent-b": { enabled: true } },
    });

    await dispose();

    const reloaded = createFakeServer();
    const disposeReloaded = contribute(reloaded.server);
    const sessions = await callRpc(reloaded.rpcs, getLoggerSessions, {});
    expect(sessions.sessions.find((s: { id: string }) => s.id === "agent-b")).toMatchObject({
      enabled: true,
      overrideEnabled: true,
    });
    expect(sessions.sessions.find((s: { id: string }) => s.id === "agent-c")).toBeUndefined();
    await disposeReloaded();
  });

  it("saves an enabled session into its own custom user folder", async () => {
    delete process.env.PASEO_LOG_DIR;
    process.env.PASEO_HOME = testRoot;
    const { server, hooks, rpcs } = createFakeServer();
    const dispose = contribute(server);

    const defaultDir = path.join(testRoot, "plugin-data", "paseo-session-logger", "session-logs");
    const customDir = path.join(testRoot, "sessions", "alpha");

    const withDir = await callRpc(rpcs, setSessionLoggerLogDir, {
      sessionId: "agent-a",
      logDir: customDir,
    });
    expect(withDir.sessions.find((s: { id: string }) => s.id === "agent-a")).toMatchObject({
      logDir: customDir,
      customLogDir: customDir,
      enabled: false,
    });

    await hooks.get("agent.close.after")?.({ agent: makeAgent("agent-a") }, {});
    expect(await fs.stat(path.join(customDir, "live.jsonl")).catch(() => null)).toBeNull();

    await callRpc(rpcs, setSessionLoggerEnabled, { sessionId: "agent-a", enabled: true });
    await hooks.get("agent.close.after")?.({ agent: makeAgent("agent-a") }, {});
    expect((await fs.stat(path.join(customDir, "live.jsonl"))).isFile()).toBe(true);
    expect(await fs.stat(path.join(defaultDir, "agent-a")).catch(() => null)).toBeNull();

    const listed = await callRpc(rpcs, getLoggerSessions, {});
    expect(listed.sessions.find((s: { id: string }) => s.id === "agent-a")).toMatchObject({
      enabled: true,
      overrideEnabled: true,
      logDir: customDir,
      customLogDir: customDir,
      hasLog: true,
    });
    await dispose();

    // Custom folder + personal switch survive a reload.
    const reloaded = createFakeServer();
    const disposeReloaded = contribute(reloaded.server);
    const sessions = await callRpc(reloaded.rpcs, getLoggerSessions, {});
    expect(
      sessions.sessions.find((s: { id: string }) => s.id === "agent-a"),
    ).toMatchObject({ customLogDir: customDir, logDir: customDir, enabled: true });

    const resetFolder = await callRpc(reloaded.rpcs, resetSessionLoggerLogDir, {
      sessionId: "agent-a",
    });
    expect(
      resetFolder.sessions.find((s: { id: string }) => s.id === "agent-a"),
    ).toMatchObject({
      customLogDir: null,
      logDir: path.join(defaultDir, "agent-a"),
      enabled: true,
    });
    await disposeReloaded();
  });

  it("rejects a session folder that collides with the shared or another session folder", async () => {
    delete process.env.PASEO_LOG_DIR;
    process.env.PASEO_HOME = testRoot;
    const { server, rpcs } = createFakeServer();
    const dispose = contribute(server);

    const defaultDir = path.join(testRoot, "plugin-data", "paseo-session-logger", "session-logs");
    await expect(
      callRpc(rpcs, setSessionLoggerLogDir, { sessionId: "agent-a", logDir: defaultDir }),
    ).rejects.toThrow(/dedicated folder|shared log folder/i);

    const customDir = path.join(testRoot, "sessions", "alpha");
    await callRpc(rpcs, setSessionLoggerLogDir, { sessionId: "agent-a", logDir: customDir });
    await expect(
      callRpc(rpcs, setSessionLoggerLogDir, { sessionId: "agent-b", logDir: customDir }),
    ).rejects.toThrow(/already used by session agent-a/i);

    const unsafeDir = path.join(path.dirname(process.execPath), "session-logs-test");
    await expect(
      callRpc(rpcs, setSessionLoggerLogDir, { sessionId: "agent-b", logDir: unsafeDir }),
    ).rejects.toThrow(/outside the Paseo app folder/i);
    await dispose();
  });

  it("rejects log folders inside the Paseo app directory", async () => {
    delete process.env.PASEO_LOG_DIR;
    process.env.PASEO_HOME = testRoot;
    const { server, rpcs } = createFakeServer();
    const dispose = contribute(server);

    const unsafeDir = path.join(path.dirname(process.execPath), "paseo-session-logs-test");
    await expect(
      callRpc(rpcs, setLoggerLogDir, { logDir: unsafeDir }),
    ).rejects.toThrow(/outside the Paseo app folder/i);

    const status = await callRpc(rpcs, getLoggerStatus, {});
    expect(status.configuredLogDir).toBe("");
    expect(status.logDir).not.toBe(unsafeDir);
    await dispose();
  });

  it("ignores a stored log folder inside the Paseo app directory on startup", async () => {
    delete process.env.PASEO_LOG_DIR;
    process.env.PASEO_HOME = testRoot;
    const unsafeDir = path.join(path.dirname(process.execPath), "paseo-session-logs-test");
    await saveConfig({ logDir: unsafeDir, enabled: true });

    const { server, rpcs } = createFakeServer();
    const dispose = contribute(server);

    const status = await callRpc(rpcs, getLoggerStatus, {});
    const defaultDir = path.join(testRoot, "plugin-data", "paseo-session-logger", "session-logs");
    expect(status.logDir).toBe(defaultDir);
    expect(status.configuredLogDir).toBe("");
    expect((await fs.stat(defaultDir)).isDirectory()).toBe(true);
    expect(JSON.parse(await fs.readFile(configFilePath(), "utf-8"))).toEqual({ enabled: true });
    await dispose();
  });

  it("persists the global log folder across plugin reloads", async () => {
    delete process.env.PASEO_LOG_DIR;
    process.env.PASEO_HOME = testRoot;
    const customDir = path.join(testRoot, "persisted-logs");

    const first = createFakeServer();
    const disposeFirst = contribute(first.server);
    await callRpc(first.rpcs, setLoggerLogDir, { logDir: customDir });
    await disposeFirst();

    const second = createFakeServer();
    const disposeSecond = contribute(second.server);
    const status = await callRpc(second.rpcs, getLoggerStatus, {});
    expect(status.logDir).toBe(customDir);
    expect(status.configuredLogDir).toBe(customDir);
    await disposeSecond();
  });
});
