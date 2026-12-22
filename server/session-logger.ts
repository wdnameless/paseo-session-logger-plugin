import * as fs from "node:fs/promises";
import { homedir } from "node:os";
import * as path from "node:path";
import type { SessionLoggerStatus } from "../shared/session-logger.js";

export interface SessionLoggerLog {
  info(message: string): void;
  error(message: string, error?: unknown): void;
}

export interface PaseoSessionLoggerConfig {
  logDir?: string;
  rotateLogs?: boolean;
  maxLogFiles?: number;
  enabled?: boolean;
  logger?: SessionLoggerLog;
}

export interface LoggedSession {
  id: string;
  [key: string]: unknown;
}

interface SessionLogRecord {
  id: string;
  workspaceId: string | null;
  savedAt: string;
  file: string;
}

const DEFAULT_MAX_LOG_FILES = 10;
const LOG_PREFIX = "[paseo-session-logger]";
const LIVE_LOG_FILE = "live.jsonl";
const SUMMARY_FILE = "session.json";

const consoleLogger: SessionLoggerLog = {
  info: (message) => console.log(`${LOG_PREFIX} ${message}`),
  error: (message, error) => console.error(`${LOG_PREFIX} ${message}`, error),
};

export function defaultLogDir(): string {
  const override = process.env.PASEO_LOG_DIR;
  if (override) return override;
  const paseoHome = process.env.PASEO_HOME || path.join(homedir(), ".paseo");
  return path.join(paseoHome, "plugin-data", "paseo-session-logger", "session-logs");
}

function sanitizeFilePart(value: string): string {
  return value.replace(/[^A-Za-z0-9_-]/g, "_");
}

/** Keeps the newest record per session id, so legacy files and session folders both count once. */
function dedupeRecords(records: SessionLogRecord[]): SessionLogRecord[] {
  const byId = new Map<string, SessionLogRecord>();
  for (const record of records) {
    const existing = byId.get(record.id);
    if (!existing || record.savedAt > existing.savedAt) {
      byId.set(record.id, record);
    }
  }
  return [...byId.values()];
}

export class SessionLogger {
  private logDir: string;
  private readonly logger: SessionLoggerLog;
  private enabled: boolean;
  private rotateLogs: boolean;
  private maxLogFiles: number;
  private records: SessionLogRecord[] = [];
  private writeQueues = new Map<string, Promise<void>>();

  constructor(config: PaseoSessionLoggerConfig = {}) {
    this.logDir = config.logDir ?? defaultLogDir();
    this.enabled = config.enabled ?? true;
    this.rotateLogs = config.rotateLogs ?? false;
    this.maxLogFiles = config.maxLogFiles ?? DEFAULT_MAX_LOG_FILES;
    this.logger = config.logger ?? consoleLogger;
  }

  public getLogDir(): string {
    return this.logDir;
  }

  public isEnabled(): boolean {
    return this.enabled;
  }

  public setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    this.logger.info(`Logging ${enabled ? "enabled" : "disabled"}`);
  }

  public setRotateLogs(rotate: boolean): void {
    this.rotateLogs = rotate;
    this.logger.info(`Log rotation ${rotate ? "enabled" : "disabled"}`);
  }

  /** Switches the destination folder at runtime, e.g. after a settings RPC. */
  async useLogDir(logDir: string): Promise<void> {
    this.logDir = logDir;
    this.logger.info(`Log directory set to ${logDir}`);
    await this.refreshRecords();
  }

  async activate(): Promise<void> {
    await fs.mkdir(this.logDir, { recursive: true });
    await this.refreshRecords();
    this.logger.info(`PaseoSessionLogger activated. Logging to ${this.logDir}`);
  }

  /**
   * Appends one JSON line to the session's live.jsonl and refreshes its
   * session.json summary. Each session gets its own folder, and every write
   * is flushed immediately so another agent can tail the log while the
   * session is still running.
   */
  public recordSessionEvent(
    session: LoggedSession,
    event: string,
    details: Record<string, unknown> = {},
  ): Promise<void> {
    if (!this.enabled) {
      this.logger.info(`Session ${session.id} event ${event} skipped (disabled)`);
      return Promise.resolve();
    }
    const previous = this.writeQueues.get(session.id) ?? Promise.resolve();
    const task = previous
      .then(() => this.writeSessionEvent(session, event, details))
      .catch((error) => {
        this.logger.error(`Failed to log session ${session.id} (${event})`, error);
      });
    this.writeQueues.set(session.id, task);
    void task.finally(() => {
      if (this.writeQueues.get(session.id) === task) {
        this.writeQueues.delete(session.id);
      }
    });
    return task;
  }

  async onSessionEnd(session: LoggedSession): Promise<void> {
    if (!this.enabled) {
      this.logger.info(`Session ${session.id} logging skipped (disabled)`);
      return;
    }
    try {
      await fs.mkdir(this.logDir, { recursive: true });
      const now = new Date();
      const logFile = path.join(
        this.logDir,
        `session-${sanitizeFilePart(session.id)}-${now.getTime()}.json`,
      );
      const data = `${JSON.stringify(session, null, 2)}\n`;
      await fs.writeFile(logFile, data, "utf-8");
      this.records.push({
        id: session.id,
        workspaceId: typeof session.workspaceId === "string" ? session.workspaceId : null,
        savedAt: now.toISOString(),
        file: logFile,
      });
      this.logger.info(`Session ${session.id} logged to ${logFile}`);
      await this.rotateLogsIfNeeded();
    } catch (error) {
      this.logger.error(`Failed to log session ${session.id}`, error);
    }
  }

  async deactivate(): Promise<void> {
    this.logger.info("PaseoSessionLogger deactivated");
  }

  public getStatus(agentId?: string): Omit<SessionLoggerStatus, "configuredLogDir" | "defaultLogDir"> {
    const sorted = [...this.records].sort((a, b) => a.savedAt.localeCompare(b.savedAt));
    const last = sorted.at(-1);
    const savedByWorkspace: Record<string, number> = {};
    for (const record of this.records) {
      if (record.workspaceId) {
        savedByWorkspace[record.workspaceId] = (savedByWorkspace[record.workspaceId] ?? 0) + 1;
      }
    }

    let session: SessionLoggerStatus["session"] = null;
    if (agentId) {
      const latest = sorted.filter((record) => record.id === agentId).at(-1);
      session = {
        agentId,
        saved: Boolean(latest),
        savedAt: latest?.savedAt ?? null,
        file: latest?.file ?? null,
      };
    }

    return {
      enabled: this.enabled,
      logDir: this.logDir,
      rotateLogs: this.rotateLogs,
      maxLogFiles: this.maxLogFiles,
      savedCount: this.records.length,
      lastSavedAt: last?.savedAt ?? null,
      savedByWorkspace,
      session,
    };
  }

  private async writeSessionEvent(
    session: LoggedSession,
    event: string,
    details: Record<string, unknown>,
  ): Promise<void> {
    const sessionDir = path.join(this.logDir, sanitizeFilePart(session.id));
    const liveFile = path.join(sessionDir, LIVE_LOG_FILE);
    const summaryFile = path.join(sessionDir, SUMMARY_FILE);
    const at = new Date().toISOString();
    await fs.mkdir(sessionDir, { recursive: true });

    const existingSummary = await this.readSummary(summaryFile);
    const firstSeenAt =
      typeof existingSummary?.firstSeenAt === "string" ? existingSummary.firstSeenAt : at;
    const previousCount =
      typeof existingSummary?.eventCount === "number" ? existingSummary.eventCount : 0;

    const line: Record<string, unknown> = {
      at,
      type: event,
      sessionId: session.id,
      workspaceId: typeof session.workspaceId === "string" ? session.workspaceId : null,
      parentAgentId: typeof session.parentAgentId === "string" ? session.parentAgentId : null,
      provider: typeof session.provider === "string" ? session.provider : null,
      title: typeof session.title === "string" ? session.title : null,
      cwd: typeof session.cwd === "string" ? session.cwd : null,
      ...details,
    };
    await fs.appendFile(liveFile, `${JSON.stringify(line)}\n`, "utf-8");

    const summary: Record<string, unknown> = {
      ...existingSummary,
      ...session,
      id: session.id,
      firstSeenAt,
      updatedAt: at,
      lastEvent: event,
      eventCount: previousCount + 1,
      liveLog: LIVE_LOG_FILE,
    };
    if (event === "agent.turn.after") {
      summary.lastTurnId = details.turnId ?? null;
      summary.lastOutcome = details.outcome ?? null;
    } else if (event === "agent.close") {
      summary.closedAt = at;
    } else if (event === "agent.archive") {
      summary.archivedAt = typeof details.archivedAt === "string" ? details.archivedAt : at;
    }
    await this.writeFileAtomic(summaryFile, `${JSON.stringify(summary, null, 2)}\n`);

    this.upsertRecord({
      id: session.id,
      workspaceId: typeof session.workspaceId === "string" ? session.workspaceId : null,
      savedAt: at,
      file: liveFile,
    });
    this.logger.info(`Session ${session.id} event ${event} -> ${liveFile}`);
    await this.rotateLogsIfNeeded();
  }

  private async readSummary(summaryFile: string): Promise<Record<string, unknown> | null> {
    try {
      const parsed: unknown = JSON.parse(await fs.readFile(summaryFile, "utf-8"));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && !(error instanceof SyntaxError)) {
        this.logger.error(`Failed to read session summary ${summaryFile}`, error);
      }
    }
    return null;
  }

  private async writeFileAtomic(target: string, content: string): Promise<void> {
    const temp = `${target}.${process.pid}.${Date.now()}.tmp`;
    await fs.writeFile(temp, content, "utf-8");
    try {
      await fs.rename(temp, target);
    } catch (error) {
      await fs.rm(temp, { force: true });
      await fs.writeFile(target, content, "utf-8");
    }
  }

  private upsertRecord(record: SessionLogRecord): void {
    const index = this.records.findIndex(
      (existing) => existing.file === record.file || existing.id === record.id,
    );
    if (index >= 0) {
      this.records[index] = record;
    } else {
      this.records.push(record);
    }
  }

  private async refreshRecords(): Promise<void> {
    try {
      const entries = await fs.readdir(this.logDir, { withFileTypes: true });
      const records: SessionLogRecord[] = [];
      for (const entry of entries) {
        const entryPath = path.join(this.logDir, entry.name);
        if (entry.isDirectory()) {
          const summaryPath = path.join(entryPath, SUMMARY_FILE);
          try {
            const [raw, stats] = await Promise.all([
              fs.readFile(summaryPath, "utf-8"),
              fs.stat(summaryPath),
            ]);
            const parsed: unknown = JSON.parse(raw);
            if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
            const id = (parsed as { id?: unknown }).id;
            if (typeof id !== "string") continue;
            const workspaceId = (parsed as { workspaceId?: unknown }).workspaceId;
            records.push({
              id,
              workspaceId: typeof workspaceId === "string" ? workspaceId : null,
              savedAt: new Date(stats.mtimeMs).toISOString(),
              file: path.join(entryPath, LIVE_LOG_FILE),
            });
          } catch {
            // Ignore folders that are not session log folders.
          }
          continue;
        }
        if (!entry.isFile() || !entry.name.startsWith("session-") || !entry.name.endsWith(".json")) {
          continue;
        }
        try {
          const [raw, stats] = await Promise.all([
            fs.readFile(entryPath, "utf-8"),
            fs.stat(entryPath),
          ]);
          const parsed: unknown = JSON.parse(raw);
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
          const id = (parsed as { id?: unknown }).id;
          if (typeof id !== "string") continue;
          const workspaceId = (parsed as { workspaceId?: unknown }).workspaceId;
          records.push({
            id,
            workspaceId: typeof workspaceId === "string" ? workspaceId : null,
            savedAt: new Date(stats.mtimeMs).toISOString(),
            file: entryPath,
          });
        } catch {
          // Ignore unreadable or malformed legacy log files.
        }
      }
      this.records = dedupeRecords(records);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        this.logger.error("Failed to read log directory", error);
      }
      this.records = [];
    }
  }

  private async rotateLogsIfNeeded(): Promise<void> {
    if (!this.rotateLogs) return;
    try {
      const entries = await fs.readdir(this.logDir, { withFileTypes: true });
      const logEntries: Array<{ path: string; mtime: number; directory: boolean }> = [];
      for (const entry of entries) {
        const entryPath = path.join(this.logDir, entry.name);
        if (entry.isDirectory()) {
          try {
            const stats = await fs.stat(path.join(entryPath, SUMMARY_FILE));
            logEntries.push({ path: entryPath, mtime: stats.mtimeMs, directory: true });
          } catch {
            // Not a session folder.
          }
        } else if (
          entry.isFile() &&
          entry.name.startsWith("session-") &&
          entry.name.endsWith(".json")
        ) {
          try {
            const stats = await fs.stat(entryPath);
            logEntries.push({ path: entryPath, mtime: stats.mtimeMs, directory: false });
          } catch {
            // Already removed.
          }
        }
      }

      if (logEntries.length > this.maxLogFiles) {
        logEntries.sort((a, b) => a.mtime - b.mtime);
        const entriesToDelete = logEntries.slice(0, logEntries.length - this.maxLogFiles);
        for (const item of entriesToDelete) {
          if (item.directory) {
            await fs.rm(item.path, { recursive: true, force: true });
          } else {
            await fs.unlink(item.path);
          }
          this.logger.info(`Rotated old ${item.directory ? "session folder" : "log file"}: ${item.path}`);
        }
        if (entriesToDelete.length > 0) {
          await this.refreshRecords();
        }
      }
    } catch (error) {
      this.logger.error("Failed to rotate log files", error);
    }
  }
}
