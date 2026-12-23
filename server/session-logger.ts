import * as fs from "node:fs/promises";
import { homedir } from "node:os";
import * as path from "node:path";
import type { SessionLoggerSession, SessionLoggerStatus } from "../shared/session-logger.js";

export interface SessionLoggerLog {
  info(message: string): void;
  error(message: string, error?: unknown): void;
}

export interface SessionOverride {
  enabled?: boolean;
  logDir?: string;
}

export interface PaseoSessionLoggerConfig {
  logDir?: string;
  rotateLogs?: boolean;
  maxLogFiles?: number;
  enabled?: boolean;
  sessions?: Record<string, SessionOverride>;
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
  title?: string | null;
  provider?: string | null;
  cwd?: string | null;
}

interface KnownSessionMeta {
  id: string;
  title: string | null;
  workspaceId: string | null;
  provider: string | null;
  cwd: string | null;
  lastSeenAt: string;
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
  private sessionOverrides: Record<string, SessionOverride> = {};
  private sessionMeta = new Map<string, KnownSessionMeta>();
  private writeQueues = new Map<string, Promise<void>>();

  constructor(config: PaseoSessionLoggerConfig = {}) {
    this.logDir = config.logDir ?? defaultLogDir();
    this.enabled = config.enabled ?? true;
    this.rotateLogs = config.rotateLogs ?? false;
    this.maxLogFiles = config.maxLogFiles ?? DEFAULT_MAX_LOG_FILES;
    this.sessionOverrides = config.sessions ? { ...config.sessions } : {};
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

  /** Replaces per-session overrides and rescans when any custom folder changed. */
  public async applySessionOverrides(overrides: Record<string, SessionOverride>): Promise<void> {
    const dirsOf = (value: Record<string, SessionOverride>) =>
      Object.values(value)
        .map((override) => override.logDir ?? "")
        .sort()
        .join("|");
    const previousDirs = dirsOf(this.sessionOverrides);
    this.sessionOverrides = { ...overrides };
    if (dirsOf(this.sessionOverrides) !== previousDirs) {
      await this.refreshRecords();
    }
  }

  /** Session logging is opt-in per session and also requires the master switch. */
  public isSessionEnabled(sessionId: string): boolean {
    return this.enabled && this.sessionOverrides[sessionId]?.enabled === true;
  }

  /** Custom folder chosen for the session, or `<logDir>/<sessionId>` by default. */
  public getSessionLogDir(sessionId: string): string {
    return this.sessionOverrides[sessionId]?.logDir ?? path.join(this.logDir, sanitizeFilePart(sessionId));
  }

  /** Remembers session metadata even while logging for that session is off. */
  public noteSession(session: LoggedSession): void {
    const existing = this.sessionMeta.get(session.id);
    const text = (key: string): string | null => {
      const value = session[key];
      return typeof value === "string" && value.length > 0 ? value : null;
    };
    this.sessionMeta.set(session.id, {
      id: session.id,
      title: text("title") ?? existing?.title ?? null,
      workspaceId: text("workspaceId") ?? existing?.workspaceId ?? null,
      provider: text("provider") ?? existing?.provider ?? null,
      cwd: text("cwd") ?? existing?.cwd ?? null,
      lastSeenAt: new Date().toISOString(),
    });
  }

  public listSessions(): SessionLoggerSession[] {
    const ids = new Set<string>();
    for (const record of this.records) ids.add(record.id);
    for (const id of this.sessionMeta.keys()) ids.add(id);
    for (const id of Object.keys(this.sessionOverrides)) ids.add(id);
    return [...ids]
      .map((id) => this.buildSessionSummary(id))
      .sort((a, b) => (b.savedAt ?? "").localeCompare(a.savedAt ?? ""));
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
   * session.json summary. Each session gets its own folder (or a custom
   * user-chosen folder), and every write is flushed immediately so another
   * agent can tail the log while the session is still running.
   */
  public recordSessionEvent(
    session: LoggedSession,
    event: string,
    details: Record<string, unknown> = {},
  ): Promise<void> {
    this.noteSession(session);
    if (!this.isSessionEnabled(session.id)) {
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

  private buildSessionSummary(sessionId: string): SessionLoggerSession {
    const meta = this.sessionMeta.get(sessionId);
    const record = [...this.records]
      .filter((entry) => entry.id === sessionId)
      .sort((a, b) => a.savedAt.localeCompare(b.savedAt))
      .at(-1);
    const override = this.sessionOverrides[sessionId] ?? {};
    const logDir = this.getSessionLogDir(sessionId);
    return {
      id: sessionId,
      title: meta?.title ?? record?.title ?? null,
      workspaceId: meta?.workspaceId ?? record?.workspaceId ?? null,
      provider: meta?.provider ?? record?.provider ?? null,
      cwd: meta?.cwd ?? record?.cwd ?? null,
      enabled: this.isSessionEnabled(sessionId),
      overrideEnabled: override.enabled ?? null,
      logDir,
      customLogDir: override.logDir ?? null,
      liveLogFile: path.join(logDir, LIVE_LOG_FILE),
      savedAt: record?.savedAt ?? null,
      hasLog: Boolean(record),
    };
  }

  private async writeSessionEvent(
    session: LoggedSession,
    event: string,
    details: Record<string, unknown>,
  ): Promise<void> {
    const sessionDir = this.getSessionLogDir(session.id);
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
      directory: sessionDir,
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
      title: typeof session.title === "string" ? session.title : null,
      provider: typeof session.provider === "string" ? session.provider : null,
      cwd: typeof session.cwd === "string" ? session.cwd : null,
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
    } catch {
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

  private async readSessionFolder(dirPath: string): Promise<SessionLogRecord | null> {
    const summaryPath = path.join(dirPath, SUMMARY_FILE);
    try {
      const [raw, stats] = await Promise.all([
        fs.readFile(summaryPath, "utf-8"),
        fs.stat(summaryPath),
      ]);
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
      const record = parsed as Record<string, unknown>;
      if (typeof record.id !== "string") return null;
      return {
        id: record.id,
        workspaceId: typeof record.workspaceId === "string" ? record.workspaceId : null,
        savedAt: new Date(stats.mtimeMs).toISOString(),
        file: path.join(dirPath, LIVE_LOG_FILE),
        title: typeof record.title === "string" ? record.title : null,
        provider: typeof record.provider === "string" ? record.provider : null,
        cwd: typeof record.cwd === "string" ? record.cwd : null,
      };
    } catch {
      return null;
    }
  }

  private async refreshRecords(): Promise<void> {
    const records: SessionLogRecord[] = [];
    const scannedSummaries = new Set<string>();
    const scanFolder = async (dirPath: string) => {
      const key = path.resolve(path.join(dirPath, SUMMARY_FILE)).toLowerCase();
      if (scannedSummaries.has(key)) return;
      scannedSummaries.add(key);
      const record = await this.readSessionFolder(dirPath);
      if (record) records.push(record);
    };

    try {
      const entries = await fs.readdir(this.logDir, { withFileTypes: true });
      for (const entry of entries) {
        const entryPath = path.join(this.logDir, entry.name);
        if (entry.isDirectory()) {
          await scanFolder(entryPath);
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
          const legacy = parsed as Record<string, unknown>;
          if (typeof legacy.id !== "string") continue;
          records.push({
            id: legacy.id,
            workspaceId: typeof legacy.workspaceId === "string" ? legacy.workspaceId : null,
            savedAt: new Date(stats.mtimeMs).toISOString(),
            file: entryPath,
            title: typeof legacy.title === "string" ? legacy.title : null,
            provider: typeof legacy.provider === "string" ? legacy.provider : null,
            cwd: typeof legacy.cwd === "string" ? legacy.cwd : null,
          });
        } catch {
          // Ignore unreadable or malformed legacy log files.
        }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        this.logger.error("Failed to read log directory", error);
      }
    }

    for (const override of Object.values(this.sessionOverrides)) {
      if (override.logDir) await scanFolder(override.logDir);
    }

    this.records = dedupeRecords(records);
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
