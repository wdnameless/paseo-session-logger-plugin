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
   * Records a lifecycle event into one JSON log per session. The file is
   * created on the first event and updated in place on later events so logs
   * appear as soon as sessions are created or complete turns.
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
    await fs.mkdir(this.logDir, { recursive: true });
    const logFile = path.join(this.logDir, `session-${sanitizeFilePart(session.id)}.json`);
    const at = new Date().toISOString();

    let existing: Record<string, unknown> | null = null;
    try {
      const parsed: unknown = JSON.parse(await fs.readFile(logFile, "utf-8"));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        existing = parsed as Record<string, unknown>;
      }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && !(error instanceof SyntaxError)) {
        this.logger.error(`Failed to read existing session log ${logFile}`, error);
      }
    }

    const events = Array.isArray(existing?.events) ? [...(existing.events as unknown[])] : [];
    events.push({ type: event, at, ...details });
    const firstSeenAt = typeof existing?.firstSeenAt === "string" ? existing.firstSeenAt : at;
    const record: Record<string, unknown> = {
      ...session,
      id: session.id,
      firstSeenAt,
      updatedAt: at,
      lastEvent: event,
      event,
      recordedAt: at,
      events,
    };
    await fs.writeFile(logFile, `${JSON.stringify(record, null, 2)}\n`, "utf-8");
    this.upsertRecord({
      id: session.id,
      workspaceId: typeof session.workspaceId === "string" ? session.workspaceId : null,
      savedAt: at,
      file: logFile,
    });
    this.logger.info(`Session ${session.id} event ${event} logged to ${logFile}`);
    await this.rotateLogsIfNeeded();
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
      const files = (await fs.readdir(this.logDir)).filter(
        (file) => file.startsWith("session-") && file.endsWith(".json"),
      );
      const records: SessionLogRecord[] = [];
      for (const file of files) {
        const fullPath = path.join(this.logDir, file);
        try {
          const [raw, stats] = await Promise.all([
            fs.readFile(fullPath, "utf-8"),
            fs.stat(fullPath),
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
            file: fullPath,
          });
        } catch {
          // Ignore unreadable or malformed log files.
        }
      }
      this.records = records;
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
      const files = await fs.readdir(this.logDir);
      const logFiles = files
        .filter((f) => f.startsWith("session-") && f.endsWith(".json"))
        .map((f) => path.join(this.logDir, f));

      if (logFiles.length > this.maxLogFiles) {
        // Sort by modification time ascending (oldest first)
        const fileStats = await Promise.all(
          logFiles.map(async (f) => ({ path: f, mtime: (await fs.stat(f)).mtimeMs })),
        );
        fileStats.sort((a, b) => a.mtime - b.mtime);

        const filesToDelete = fileStats.slice(0, fileStats.length - this.maxLogFiles);
        const deleted = new Set<string>();
        for (const file of filesToDelete) {
          await fs.unlink(file.path);
          deleted.add(file.path);
          this.logger.info(`Rotated old log file: ${file.path}`);
        }
        if (deleted.size > 0) {
          this.records = this.records.filter((record) => !deleted.has(record.file));
        }
      }
    } catch (error) {
      this.logger.error("Failed to rotate log files", error);
    }
  }
}
