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
  });

  it("should sanitize session ids used in file names", async () => {
    const logger = new SessionLogger();
    await logger.onSessionEnd({ id: "../../escape" });

    const files = await fs.readdir(testLogDir);
    expect(files.some((f) => f.includes(".."))).toBe(false);
    expect(files.some((f) => f.includes("/"))).toBe(false);
    expect(files.some((f) => f.startsWith("session-______escape-"))).toBe(true);
  });
});
