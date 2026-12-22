import type { PluginServerContext } from "@getpaseo/plugin/server";
import { clearConfig, loadConfig, saveConfig } from "./server/config-store.js";
import { resolveLogDir } from "./server/log-dir.js";
import { defaultLogDir, SessionLogger } from "./server/session-logger.js";
import {
  getLoggerStatus,
  resetLoggerLogDir,
  setLoggerLogDir,
  type SessionLoggerStatus,
} from "./shared/session-logger.js";

export default function contribute(server: PluginServerContext) {
  const logger = new SessionLogger();
  let configuredLogDir = "";

  const ready = (async () => {
    const config = await loadConfig();
    if (config.logDir) {
      configuredLogDir = config.logDir;
      await logger.useLogDir(config.logDir);
    }
    await logger.activate();
  })().catch((error) => {
    console.error("[paseo-session-logger] failed to initialize", error);
  });

  const buildStatus = (agentId?: string): SessionLoggerStatus => ({
    ...logger.getStatus(agentId),
    configuredLogDir,
    defaultLogDir: defaultLogDir(),
  });

  server.handle(getLoggerStatus, async ({ agentId }) => {
    await ready;
    return buildStatus(agentId);
  });

  server.handle(setLoggerLogDir, async ({ logDir }) => {
    await ready;
    const resolved = await resolveLogDir(logDir);
    await saveConfig({ logDir: resolved });
    configuredLogDir = resolved;
    await logger.useLogDir(resolved);
    return buildStatus();
  });

  server.handle(resetLoggerLogDir, async () => {
    await ready;
    await clearConfig();
    configuredLogDir = "";
    await logger.useLogDir(defaultLogDir());
    return buildStatus();
  });

  const removeCloseHook = server.addHook("agent.close.after", async ({ agent }) => {
    await ready;
    await logger.onSessionEnd({
      ...agent,
      event: "agent.close",
      recordedAt: new Date().toISOString(),
    });
  });

  const removeArchiveHook = server.addHook("agent.archive.after", async ({ agent, archivedAt }) => {
    await ready;
    await logger.onSessionEnd({
      ...agent,
      event: "agent.archive",
      archivedAt,
      recordedAt: new Date().toISOString(),
    });
  });

  return async () => {
    removeCloseHook();
    removeArchiveHook();
    await ready;
    await logger.deactivate();
  };
}
