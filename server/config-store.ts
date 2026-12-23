import * as fs from "node:fs/promises";
import { homedir } from "node:os";
import * as path from "node:path";

export interface SessionLoggerOverrideFile {
  enabled?: boolean;
  logDir?: string;
}

export interface SessionLoggerConfigFile {
  logDir?: string;
  enabled?: boolean;
  sessions?: Record<string, SessionLoggerOverrideFile>;
}

export function pluginDataDir(): string {
  const paseoHome = process.env.PASEO_HOME || path.join(homedir(), ".paseo");
  return path.join(paseoHome, "plugin-data", "paseo-session-logger");
}

export function configFilePath(): string {
  return path.join(pluginDataDir(), "config.json");
}

function parseSessionOverrides(value: unknown): Record<string, SessionLoggerOverrideFile> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const sessions: Record<string, SessionLoggerOverrideFile> = {};
  for (const [sessionId, raw] of Object.entries(value as Record<string, unknown>)) {
    if (!sessionId || !raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const entry = raw as { enabled?: unknown; logDir?: unknown };
    const override: SessionLoggerOverrideFile = {};
    if (typeof entry.enabled === "boolean") override.enabled = entry.enabled;
    if (typeof entry.logDir === "string" && entry.logDir.trim()) {
      override.logDir = entry.logDir.trim();
    }
    if (Object.keys(override).length > 0) sessions[sessionId] = override;
  }
  return Object.keys(sessions).length > 0 ? sessions : undefined;
}

export async function loadConfig(): Promise<SessionLoggerConfigFile> {
  try {
    const raw = await fs.readFile(configFilePath(), "utf-8");
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const record = parsed as { logDir?: unknown; enabled?: unknown; sessions?: unknown };
    const config: SessionLoggerConfigFile = {};
    if (typeof record.logDir === "string" && record.logDir.trim()) {
      config.logDir = record.logDir.trim();
    }
    if (typeof record.enabled === "boolean") {
      config.enabled = record.enabled;
    }
    const sessions = parseSessionOverrides(record.sessions);
    if (sessions) config.sessions = sessions;
    return config;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    console.error("[paseo-session-logger] failed to read config.json", error);
    return {};
  }
}

export async function saveConfig(config: SessionLoggerConfigFile): Promise<void> {
  await fs.mkdir(pluginDataDir(), { recursive: true });
  const data = `${JSON.stringify(config, null, 2)}\n`;
  await fs.writeFile(configFilePath(), data, "utf-8");
}

export async function clearConfig(): Promise<void> {
  try {
    await fs.unlink(configFilePath());
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}
