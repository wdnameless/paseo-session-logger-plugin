import * as fs from "node:fs/promises";
import { homedir } from "node:os";
import * as path from "node:path";

export interface SessionLoggerConfigFile {
  logDir?: string;
  enabled?: boolean;
}

export function pluginDataDir(): string {
  const paseoHome = process.env.PASEO_HOME || path.join(homedir(), ".paseo");
  return path.join(paseoHome, "plugin-data", "paseo-session-logger");
}

export function configFilePath(): string {
  return path.join(pluginDataDir(), "config.json");
}

export async function loadConfig(): Promise<SessionLoggerConfigFile> {
  try {
    const raw = await fs.readFile(configFilePath(), "utf-8");
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const record = parsed as { logDir?: unknown; enabled?: unknown };
    const config: SessionLoggerConfigFile = {};
    if (typeof record.logDir === "string" && record.logDir.trim()) {
      config.logDir = record.logDir.trim();
    }
    if (typeof record.enabled === "boolean") {
      config.enabled = record.enabled;
    }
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
