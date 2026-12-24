import * as fs from "node:fs/promises";
import { homedir } from "node:os";
import * as path from "node:path";
import type { SessionLoggerSession, SessionLoggerStatus } from "../shared/session-logger.js";
import { buildTranscriptMarkdown, extractTranscriptTurns } from "./transcript.js";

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
const TRANSCRIPT_FILE = "transcript.md";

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

const MAX_FOLDER_NAME_LENGTH = 100;

export function fallbackSessionFolderName(sessionId: string): string {
  const shortId = sanitizeFilePart(sessionId).slice(0, 8) || "log";
  return `Session ${shortId}`;
}

/** Turns a session title into a readable, Windows-safe folder name. */
export function sanitizeSessionFolderName(title: string): string {
  let name = title
    .normalize("NFC")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/[<>:"/\\|?*]+/g, " - ")
    .replace(/\s+/g, " ")
    .replace(/^[-\s.]+|[-\s.]+$/g, "");
  if (!name) return "";
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9]|conin\$|conout\$)(\.|$)/i.test(name)) {
    name = `Session ${name}`;
  }
  const chars = Array.from(name);
  if (chars.length > MAX_FOLDER_NAME_LENGTH) {
    name = chars.slice(0, MAX_FOLDER_NAME_LENGTH).join("").replace(/[-\s.]+$/g, "");
  }
  return name;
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
  private folderNames = new Map<string, string>();
  private existingFolders = new Set<string>();
  private occupiedFolderKeys = new Map<string, string | null>();
  private lastTitleSyncAt = 0;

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

  /** Custom folder chosen for the session, or `<logDir>/<session title>` by default. */
  public getSessionLogDir(sessionId: string): string {
    const override = this.sessionOverrides[sessionId];
    if (override?.logDir) return override.logDir;
    return path.join(this.logDir, this.ensureFolderName(sessionId));
  }

  /** Remembers session metadata even while logging for that session is off. */
  public noteSession(session: LoggedSession): void {
    const existing = this.sessionMeta.get(session.id);
    const knownRecord = this.records.find((record) => record.id === session.id);
    const text = (key: string): string | null => {
      const value = session[key];
      return typeof value === "string" && value.length > 0 ? value : null;
    };
    this.sessionMeta.set(session.id, {
      id: session.id,
      title:
        text("title") ?? existing?.title ?? (knownRecord?.title?.trim() ? knownRecord.title : null),
      workspaceId: text("workspaceId") ?? existing?.workspaceId ?? knownRecord?.workspaceId ?? null,
      provider: text("provider") ?? existing?.provider ?? knownRecord?.provider ?? null,
      cwd: text("cwd") ?? existing?.cwd ?? knownRecord?.cwd ?? null,
      lastSeenAt: new Date().toISOString(),
    });
    if (typeof session.title === "string" && session.title.trim()) {
      this.refreshReservedFolderName(session.id);
    }
  }

  /** Updates a known session's title without inventing sessions from unrelated agents. */
  public applyKnownSessionTitle(sessionId: string, title: string): boolean {
    const cleaned = title.trim();
    if (!cleaned) return false;
    let changed = false;
    const meta = this.sessionMeta.get(sessionId);
    if (meta && meta.title !== cleaned) {
      meta.title = cleaned;
      changed = true;
    }
    for (const record of this.records) {
      if (record.id === sessionId && record.title !== cleaned) {
        record.title = cleaned;
        changed = true;
      }
    }
    return changed;
  }

  /**
   * Paseo knows the display names for older sessions whose stored summaries
   * predate title capture. Refresh those titles once per UI query burst and
   * rename any legacy id-named folders to match.
   */
  public async syncTitlesFromPaseo(paseo: unknown): Promise<void> {
    const now = Date.now();
    if (now - this.lastTitleSyncAt < 15_000) return;
    const agents = (paseo as { agents?: { list?: (options?: unknown) => Promise<unknown> } } | null)
      ?.agents;
    if (!agents || typeof agents.list !== "function") return;
    this.lastTitleSyncAt = now;
    try {
      const result = await agents.list({ filter: { includeArchived: true } });
      const entries = (result as { entries?: unknown })?.entries;
      if (!Array.isArray(entries)) return;
      let changed = false;
      for (const entry of entries) {
        const agent = (entry as { agent?: unknown })?.agent;
        if (!agent || typeof agent !== "object") continue;
        const { id, title } = agent as { id?: unknown; title?: unknown };
        if (typeof id === "string" && typeof title === "string" && title.trim()) {
          changed = this.applyKnownSessionTitle(id, title) || changed;
        }
      }
      if (changed) {
        await this.migrateSessionFolders();
        await this.ensureTranscripts();
      }
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      this.logger.info(`Could not refresh session titles from Paseo: ${detail}`);
    }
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
    await this.migrateSessionFolders();
    await this.ensureTranscripts();
  }

  async activate(): Promise<void> {
    await fs.mkdir(this.logDir, { recursive: true });
    await this.refreshRecords();
    await this.migrateSessionFolders();
    await this.ensureTranscripts();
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

  private folderKey(name: string): string {
    return name.toLowerCase();
  }

  private desiredFolderName(sessionId: string): string {
    const metaTitle = this.sessionMeta.get(sessionId)?.title?.trim() ?? "";
    let recordTitle = "";
    if (!metaTitle) {
      for (const record of this.records) {
        if (record.id === sessionId && typeof record.title === "string" && record.title.trim()) {
          recordTitle = record.title.trim();
          break;
        }
      }
    }
    const sanitized = sanitizeSessionFolderName(metaTitle || recordTitle);
    return sanitized || fallbackSessionFolderName(sessionId);
  }

  private refreshReservedFolderName(sessionId: string): void {
    const reserved = this.folderNames.get(sessionId);
    if (!reserved || this.existingFolders.has(sessionId)) return;
    const desired = this.desiredFolderName(sessionId);
    if (this.folderKey(reserved) !== this.folderKey(desired)) {
      this.releaseFolderName(sessionId);
      this.reserveFolderName(sessionId, desired);
    }
  }

  private reserveFolderName(sessionId: string, desired: string): string {
    const base = desired || fallbackSessionFolderName(sessionId);
    for (let index = 1; index < 10_000; index += 1) {
      const candidate = index === 1 ? base : `${base} (${index})`;
      const key = this.folderKey(candidate);
      if (!this.occupiedFolderKeys.has(key)) {
        this.folderNames.set(sessionId, candidate);
        this.occupiedFolderKeys.set(key, sessionId);
        return candidate;
      }
    }
    const unique = `${base} (${Date.now()})`;
    this.folderNames.set(sessionId, unique);
    this.occupiedFolderKeys.set(this.folderKey(unique), sessionId);
    return unique;
  }

  private releaseFolderName(sessionId: string): void {
    const name = this.folderNames.get(sessionId);
    if (!name) return;
    const key = this.folderKey(name);
    if (this.occupiedFolderKeys.get(key) === sessionId) {
      this.occupiedFolderKeys.delete(key);
    }
    this.folderNames.delete(sessionId);
  }

  private ensureFolderName(sessionId: string): string {
    const existing = this.folderNames.get(sessionId);
    const desired = this.desiredFolderName(sessionId);
    if (existing) {
      if (!this.existingFolders.has(sessionId) && this.folderKey(existing) !== this.folderKey(desired)) {
        this.releaseFolderName(sessionId);
        return this.reserveFolderName(sessionId, desired);
      }
      return existing;
    }
    return this.reserveFolderName(sessionId, desired);
  }

  private async ensureSessionFolder(session: LoggedSession): Promise<string> {
    const override = this.sessionOverrides[session.id];
    if (override?.logDir) return override.logDir;
    const existingName = this.folderNames.get(session.id);
    const desired = this.desiredFolderName(session.id);
    if (existingName && this.existingFolders.has(session.id)) {
      if (this.folderKey(existingName) !== this.folderKey(desired)) {
        await this.moveDefaultSessionFolder(session.id, existingName, desired);
      }
      return path.join(this.logDir, this.folderNames.get(session.id) ?? existingName);
    }
    if (existingName) {
      if (this.folderKey(existingName) === this.folderKey(desired)) {
        return path.join(this.logDir, existingName);
      }
      this.releaseFolderName(session.id);
    }
    const fresh = this.reserveFolderName(session.id, desired);
    return path.join(this.logDir, fresh);
  }

  private async moveDefaultSessionFolder(
    sessionId: string,
    currentName: string,
    desired: string,
  ): Promise<boolean> {
    const currentKey = this.folderKey(currentName);
    const currentPath = path.join(this.logDir, currentName);
    for (let index = 1; index < 10_000; index += 1) {
      const targetName = index === 1 ? desired : `${desired} (${index})`;
      const targetKey = this.folderKey(targetName);
      if (targetKey === currentKey) return false;
      if (this.occupiedFolderKeys.has(targetKey)) continue;
      const targetPath = path.join(this.logDir, targetName);
      try {
        await fs.lstat(targetPath);
        this.occupiedFolderKeys.set(targetKey, null);
        continue;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
          this.logger.error(`Failed to inspect session folder target ${targetPath}`, error);
          return false;
        }
      }
      try {
        await fs.rename(currentPath, targetPath);
      } catch (error) {
        this.logger.error(
          `Failed to rename session folder ${currentPath} -> ${targetPath}`,
          error,
        );
        return false;
      }
      if (this.occupiedFolderKeys.get(currentKey) === sessionId) {
        this.occupiedFolderKeys.delete(currentKey);
      }
      this.occupiedFolderKeys.set(targetKey, sessionId);
      this.folderNames.set(sessionId, targetName);
      await this.updateSummaryDirectory(targetPath);
      for (const record of this.records) {
        if (record.id === sessionId && this.folderKey(path.dirname(record.file)) === currentKey) {
          record.file = path.join(targetPath, path.basename(record.file));
        }
      }
      this.logger.info(`Renamed session ${sessionId} log folder to "${targetName}"`);
      return true;
    }
    return false;
  }

  private async updateSummaryDirectory(dirPath: string, title?: string): Promise<void> {
    const summaryFile = path.join(dirPath, SUMMARY_FILE);
    try {
      const parsed: unknown = JSON.parse(await fs.readFile(summaryFile, "utf-8"));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
      const record = parsed as Record<string, unknown>;
      let changed = false;
      if (record.directory !== dirPath) {
        record.directory = dirPath;
        changed = true;
      }
      if (title && typeof title === "string" && title.trim() && record.title !== title) {
        record.title = title;
        changed = true;
      }
      if (changed) {
        await this.writeFileAtomic(summaryFile, `${JSON.stringify(record, null, 2)}\n`);
      }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && !(error instanceof SyntaxError)) {
        this.logger.error(`Failed to update session summary ${summaryFile}`, error);
      }
    }
  }

  /** Renames legacy id-named folders to their session title; collision suffixes stay stable. */
  public async migrateSessionFolders(): Promise<void> {
    if (this.existingFolders.size === 0) return;
    let changed = false;
    const ids = [...this.existingFolders].sort((a, b) => a.localeCompare(b));
    for (const sessionId of ids) {
      if (this.sessionOverrides[sessionId]?.logDir) continue;
      const metaTitle = this.sessionMeta.get(sessionId)?.title?.trim();
      let recordTitle: string | undefined;
      if (!metaTitle) {
        recordTitle = this.records.find(
          (record) => record.id === sessionId && record.title?.trim(),
        )?.title?.trim();
      }
      const title = metaTitle || recordTitle;
      if (!title) continue;
      const desired = sanitizeSessionFolderName(title) || fallbackSessionFolderName(sessionId);
      const current = this.folderNames.get(sessionId);
      if (!current || this.folderKey(current) === this.folderKey(desired)) continue;
      const moved = await this.moveDefaultSessionFolder(sessionId, current, desired);
      if (moved) {
        await this.updateSummaryDirectory(path.join(this.logDir, this.folderNames.get(sessionId)!), title);
        this.updateRecordTitle(sessionId, title);
        changed = true;
      }
    }
    if (changed) await this.refreshRecords();
  }

  private updateRecordTitle(sessionId: string, title: string): void {
    for (const record of this.records) {
      if (record.id === sessionId) record.title = title;
    }
  }

  private async writeSessionEvent(
    session: LoggedSession,
    event: string,
    details: Record<string, unknown>,
  ): Promise<void> {
    const sessionDir = await this.ensureSessionFolder(session);
    const liveFile = path.join(sessionDir, LIVE_LOG_FILE);
    const summaryFile = path.join(sessionDir, SUMMARY_FILE);
    const at = new Date().toISOString();
    await fs.mkdir(sessionDir, { recursive: true });
    if (!this.sessionOverrides[session.id]?.logDir) {
      this.existingFolders.add(session.id);
    }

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

    const sessionForSummary: Record<string, unknown> = { ...session };
    if (typeof sessionForSummary.title !== "string" || !sessionForSummary.title.trim()) {
      const existingTitle =
        typeof existingSummary?.title === "string" ? existingSummary.title.trim() : "";
      const knownTitle = this.sessionMeta.get(session.id)?.title?.trim() ?? "";
      if (existingTitle) sessionForSummary.title = existingTitle;
      else if (knownTitle) sessionForSummary.title = knownTitle;
    }
    const summary: Record<string, unknown> = {
      ...existingSummary,
      ...sessionForSummary,
      id: session.id,
      firstSeenAt,
      updatedAt: at,
      lastEvent: event,
      eventCount: previousCount + 1,
      liveLog: LIVE_LOG_FILE,
      transcript: TRANSCRIPT_FILE,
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

    const transcriptPath = path.join(sessionDir, TRANSCRIPT_FILE);
    if (event === "agent.turn.after") {
      await this.rebuildTranscript(sessionDir, summary);
    } else {
      try {
        await fs.access(transcriptPath);
      } catch {
        await this.rebuildTranscript(sessionDir, summary);
      }
    }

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

  private transcriptTitle(summary: Record<string, unknown>, sessionDir: string): string {
    const direct = typeof summary.title === "string" ? summary.title.trim() : "";
    if (direct) return direct.replace(/\s+/g, " ");
    const id = typeof summary.id === "string" ? summary.id : "";
    const metaTitle = id ? this.sessionMeta.get(id)?.title?.trim() ?? "" : "";
    if (metaTitle) return metaTitle.replace(/\s+/g, " ");
    const folderName = path.basename(sessionDir).trim();
    return folderName || "Untitled session";
  }

  private summaryForTranscript(
    summary: Record<string, unknown>,
    sessionDir: string,
  ): Record<string, unknown> {
    const title = this.transcriptTitle(summary, sessionDir);
    if (typeof summary.title === "string" && summary.title.trim()) return summary;
    return { ...summary, title };
  }

  private async readTranscriptHeader(transcriptFile: string): Promise<string | null> {
    try {
      const handle = await fs.open(transcriptFile, "r");
      try {
        const buffer = Buffer.alloc(512);
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
        return buffer.subarray(0, bytesRead).toString("utf-8").split(/\r?\n/)[0] ?? "";
      } finally {
        await handle.close();
      }
    } catch {
      return null;
    }
  }

  private async rebuildTranscript(
    sessionDir: string,
    summary: Record<string, unknown>,
  ): Promise<void> {
    const liveFile = path.join(sessionDir, LIVE_LOG_FILE);
    const transcriptFile = path.join(sessionDir, TRANSCRIPT_FILE);
    try {
      const raw = await fs.readFile(liveFile, "utf-8");
      const transcriptSummary = this.summaryForTranscript(summary, sessionDir);
      const markdown = buildTranscriptMarkdown(transcriptSummary, extractTranscriptTurns(raw));
      await this.writeFileAtomic(transcriptFile, markdown);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        this.logger.error(`Failed to write session transcript ${transcriptFile}`, error);
      }
    }
  }

  /** Backfills transcript.md for sessions written before readable transcripts existed. */
  public async ensureTranscripts(): Promise<void> {
    const dirs = new Set<string>();
    for (const record of this.records) {
      if (path.basename(record.file) === LIVE_LOG_FILE) {
        dirs.add(path.dirname(record.file));
      }
    }
    for (const dir of dirs) {
      const liveFile = path.join(dir, LIVE_LOG_FILE);
      const summaryFile = path.join(dir, SUMMARY_FILE);
      const transcriptFile = path.join(dir, TRANSCRIPT_FILE);
      try {
        const liveStat = await fs.stat(liveFile);
        const transcriptStat = await fs.stat(transcriptFile).catch(() => null);
        const summary = (await this.readSummary(summaryFile)) ?? {};
        let summaryChanged = false;
        if (summary.transcript !== TRANSCRIPT_FILE) {
          summary.transcript = TRANSCRIPT_FILE;
          summaryChanged = true;
        }
        const summaryId = typeof summary.id === "string" ? summary.id : "";
        const knownTitle = summaryId ? this.sessionMeta.get(summaryId)?.title?.trim() ?? "" : "";
        if (
          knownTitle &&
          (typeof summary.title !== "string" || !summary.title.trim())
        ) {
          summary.title = knownTitle;
          summaryChanged = true;
        }
        const expectedHeader = `# ${this.transcriptTitle(summary, dir)}`;
        let needsRebuild = !transcriptStat || transcriptStat.mtimeMs < liveStat.mtimeMs;
        if (!needsRebuild) {
          const header = await this.readTranscriptHeader(transcriptFile);
          if (header !== expectedHeader) needsRebuild = true;
        }
        if (needsRebuild) {
          const raw = await fs.readFile(liveFile, "utf-8");
          const transcriptSummary = this.summaryForTranscript(summary, dir);
          const markdown = buildTranscriptMarkdown(transcriptSummary, extractTranscriptTurns(raw));
          await this.writeFileAtomic(transcriptFile, markdown);
        }
        if (summaryChanged) {
          await this.writeFileAtomic(summaryFile, `${JSON.stringify(summary, null, 2)}\n`);
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
          this.logger.error(`Failed to build session transcript in ${dir}`, error);
        }
      }
    }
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
    const folderCandidates = new Map<string, { name: string; savedAt: string }>();
    const existingFolders = new Set<string>();
    const occupiedFolderKeys = new Map<string, string | null>();

    const scanFolder = async (dirPath: string): Promise<SessionLogRecord | null> => {
      const key = path.resolve(path.join(dirPath, SUMMARY_FILE)).toLowerCase();
      if (scannedSummaries.has(key)) return null;
      scannedSummaries.add(key);
      return this.readSessionFolder(dirPath);
    };

    try {
      const entries = await fs.readdir(this.logDir, { withFileTypes: true });
      for (const entry of entries) {
        const entryPath = path.join(this.logDir, entry.name);
        if (entry.isDirectory()) {
          const record = await scanFolder(entryPath);
          occupiedFolderKeys.set(entry.name.toLowerCase(), record?.id ?? null);
          if (record) {
            records.push(record);
            existingFolders.add(record.id);
            const previous = folderCandidates.get(record.id);
            if (!previous || record.savedAt > previous.savedAt) {
              folderCandidates.set(record.id, { name: entry.name, savedAt: record.savedAt });
            }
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
      if (!override.logDir) continue;
      const record = await scanFolder(override.logDir);
      if (record) records.push(record);
    }

    this.records = dedupeRecords(records);
    this.folderNames = new Map(
      [...folderCandidates].map(([sessionId, value]) => [sessionId, value.name]),
    );
    this.existingFolders = existingFolders;
    this.occupiedFolderKeys = occupiedFolderKeys;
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
