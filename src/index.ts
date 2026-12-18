import { PaseoPlugin, Session } from '@paseo/core';
import * as fs from 'fs/promises';
import * as path from 'path';

export interface PaseoSessionLoggerConfig {
  rotateLogs?: boolean;
  maxLogFiles?: number;
}

export class PaseoSessionLoggerPlugin extends PaseoPlugin {
  private logDir: string;
  private enabled: boolean = true;
  private rotateLogs: boolean = false;
  private maxLogFiles: number = 10;

  constructor(config?: PaseoSessionLoggerConfig) {
    super({
      name: 'paseo-session-logger',
      version: '1.0.0',
      description: 'Logs Paseo sessions for auditing and review',
    });
    this.logDir = process.env.PASEO_LOG_DIR || path.join(process.cwd(), 'session-logs');
    if (config) {
      if (config.rotateLogs !== undefined) this.rotateLogs = config.rotateLogs;
      if (config.maxLogFiles !== undefined) this.maxLogFiles = config.maxLogFiles;
    }
  }

  public setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    this.logger.info(`Logging ${enabled ? 'enabled' : 'disabled'}`);
  }

  public isEnabled(): boolean {
    return this.enabled;
  }

  public setRotateLogs(rotate: boolean): void {
    this.rotateLogs = rotate;
    this.logger.info(`Log rotation ${rotate ? 'enabled' : 'disabled'}`);
  }

  async activate(): Promise<void> {
    await fs.mkdir(this.logDir, { recursive: true });
    this.logger.info(`PaseoSessionLoggerPlugin activated. Logging to ${this.logDir}`);
  }

  private async rotateLogsIfNeeded(): Promise<void> {
    if (!this.rotateLogs) return;
    try {
      const files = await fs.readdir(this.logDir);
      const logFiles = files
        .filter(f => f.startsWith('session-') && f.endsWith('.json'))
        .map(f => path.join(this.logDir, f));

      if (logFiles.length > this.maxLogFiles) {
        // Sort by modification time ascending (oldest first)
        const fileStats = await Promise.all(
          logFiles.map(async f => ({ path: f, mtime: (await fs.stat(f)).mtimeMs }))
        );
        fileStats.sort((a, b) => a.mtime - b.mtime);

        const filesToDelete = fileStats.slice(0, logFiles.length - this.maxLogFiles);
        for (const file of filesToDelete) {
          await fs.unlink(file.path);
          this.logger.info(`Rotated old log file: ${file.path}`);
        }
      }
    } catch (error) {
      this.logger.error('Failed to rotate log files:', error);
    }
  }

  async onSessionEnd(session: Session): Promise<void> {
    if (!this.enabled) {
      this.logger.info(`Session ${session.id} logging skipped (disabled)`);
      return;
    }
    try {
      const logFile = path.join(this.logDir, `session-${session.id}-${Date.now()}.json`);
      const data = JSON.stringify(session, null, 2);
      await fs.writeFile(logFile, data, 'utf-8');
      this.logger.info(`Session ${session.id} logged to ${logFile}`);
      await this.rotateLogsIfNeeded();
    } catch (error) {
      this.logger.error(`Failed to log session ${session.id}:`, error);
    }
  }

  async deactivate(): Promise<void> {
    this.logger.info('PaseoSessionLoggerPlugin deactivated');
  }
}
