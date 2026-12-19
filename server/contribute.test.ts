import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import contribute from "../index.server.js";

type HookHandler = (payload: any, context: any) => Promise<void> | void;

describe("paseo-session-logger server entry", () => {
  const testLogDir = path.join(process.cwd(), "test-session-logs-contribute");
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

  function createFakeServer() {
    const hooks = new Map<string, HookHandler>();
    const removed: string[] = [];
    const server = {
      addHook: (name: string, handler: HookHandler) => {
        hooks.set(name, handler);
        return () => {
          removed.push(name);
        };
      },
    } as unknown as PluginServerContext;
    return { server, hooks, removed };
  }

  it("registers agent lifecycle hooks and logs a record when an agent closes", async () => {
    const { server, hooks, removed } = createFakeServer();
    const dispose = contribute(server);

    expect(hooks.has("agent.close.after")).toBe(true);
    expect(hooks.has("agent.archive.after")).toBe(true);

    const agent = {
      id: "agent-123",
      workspaceId: "ws-1",
      parentAgentId: null,
      provider: "opencode",
      cwd: "C:/tmp/project",
      title: "Demo agent",
      background: false,
      metadata: {},
    };

    await hooks.get("agent.close.after")?.({ agent }, {});

    const files = await fs.readdir(testLogDir);
    const logFile = files.find((f) => f.startsWith("session-agent-123-"));
    expect(logFile).toBeDefined();

    const parsed = JSON.parse(await fs.readFile(path.join(testLogDir, logFile!), "utf-8"));
    expect(parsed.id).toBe("agent-123");
    expect(parsed.event).toBe("agent.close");
    expect(parsed.provider).toBe("opencode");
    expect(typeof parsed.recordedAt).toBe("string");

    await dispose();
    expect(removed).toEqual(["agent.close.after", "agent.archive.after"]);
  });

  it("logs an archive record with the archive timestamp", async () => {
    const { server, hooks } = createFakeServer();
    const dispose = contribute(server);

    await hooks.get("agent.archive.after")?.({
      agent: { id: "agent-456", workspaceId: null, parentAgentId: null, provider: "codex", cwd: "/work", title: null, background: false, metadata: {} },
      archivedAt: "2026-12-19T00:00:00.000Z",
    }, {});

    const files = await fs.readdir(testLogDir);
    const logFile = files.find((f) => f.startsWith("session-agent-456-"));
    expect(logFile).toBeDefined();

    const parsed = JSON.parse(await fs.readFile(path.join(testLogDir, logFile!), "utf-8"));
    expect(parsed.event).toBe("agent.archive");
    expect(parsed.archivedAt).toBe("2026-12-19T00:00:00.000Z");

    await dispose();
  });
});
