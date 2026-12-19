import * as fs from "node:fs/promises";
import { homedir } from "node:os";
import * as path from "node:path";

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
  private readonly logDir: string;
  private readonly logger: SessionLoggerLog;
  private enabled: boolean;
  private rotateLogs: boolean;
  private maxLogFiles: number;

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

  async activate(): Promise<void> {
    await fs.mkdir(this.logDir, { recursive: true });
    this.logger.info(`PaseoSessionLogger activated. Logging to ${this.logDir}`);
  }

  async onSessionEnd(session: LoggedSession): Promise<void> {
    if (!this.enabled) {
      this.logger.info(`Session ${session.id} logging skipped (disabled)`);
      return;
    }
    try {
      await fs.mkdir(this.logDir, { recursive: true });
      const logFile = path.join(this.logDir, `session-${sanitizeFilePart(session.id)}-${Date.now()}.json`);
      const data = `${JSON.stringify(session, null, 2)}\n`;
      await fs.writeFile(logFile, data, "utf-8");
      this.logger.info(`Session ${session.id} logged to ${logFile}`);
      await this.rotateLogsIfNeeded();
    } catch (error) {
      this.logger.error(`Failed to log session ${session.id}`, error);
    }
  }

  async deactivate(): Promise<void> {
    this.logger.info("PaseoSessionLogger deactivated");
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
        for (const file of filesToDelete) {
          await fs.unlink(file.path);
          this.logger.info(`Rotated old log file: ${file.path}`);
        }
      }
    } catch (error) {
      this.logger.error("Failed to rotate log files", error);
    }
  }
}
