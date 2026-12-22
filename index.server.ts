import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  clearConfig,
  loadConfig,
  saveConfig,
  type SessionLoggerConfigFile,
} from "./server/config-store.js";
import { resolveLogDir, isInsidePaseoAppDir } from "./server/log-dir.js";
import { defaultLogDir, SessionLogger } from "./server/session-logger.js";
import { readTurnEntries } from "./server/turn-timeline.js";
import {
  getLoggerStatus,
  resetLoggerLogDir,
  setLoggerEnabled,
  setLoggerLogDir,
  type SessionLoggerStatus,
} from "./shared/session-logger.js";

export default function contribute(server: PluginServerContext) {
  const logger = new SessionLogger();
  let configuredLogDir = "";
  let currentConfig: SessionLoggerConfigFile = {};

  const ready = (async () => {
    currentConfig = await loadConfig();
    if (currentConfig.logDir && isInsidePaseoAppDir(currentConfig.logDir)) {
      console.warn(
        `[paseo-session-logger] ignoring log folder inside the Paseo app directory: ${currentConfig.logDir}`,
      );
      const next: SessionLoggerConfigFile = { ...currentConfig };
      delete next.logDir;
      try {
        if (Object.keys(next).length === 0) {
          await clearConfig();
        } else {
          await saveConfig(next);
        }
      } catch (error) {
        console.error("[paseo-session-logger] failed to clear unsafe log folder", error);
      }
      currentConfig = next;
    } else if (currentConfig.logDir) {
      configuredLogDir = currentConfig.logDir;
      await logger.useLogDir(currentConfig.logDir);
    }
    if (currentConfig.enabled !== undefined) {
      logger.setEnabled(currentConfig.enabled);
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

  server.handle(setLoggerEnabled, async ({ enabled }) => {
    await ready;
    currentConfig = { ...currentConfig, enabled };
    await saveConfig(currentConfig);
    logger.setEnabled(enabled);
    return buildStatus();
  });

  server.handle(setLoggerLogDir, async ({ logDir }) => {
    await ready;
    const resolved = await resolveLogDir(logDir);
    currentConfig = { ...currentConfig, logDir: resolved };
    await saveConfig(currentConfig);
    configuredLogDir = resolved;
    await logger.useLogDir(resolved);
    return buildStatus();
  });

  server.handle(resetLoggerLogDir, async () => {
    await ready;
    const next: SessionLoggerConfigFile = { ...currentConfig };
    delete next.logDir;
    if (Object.keys(next).length === 0) {
      await clearConfig();
    } else {
      await saveConfig(next);
    }
    currentConfig = next;
    configuredLogDir = "";
    await logger.useLogDir(defaultLogDir());
    return buildStatus();
  });

  const removeCreateHook = server.addHook("agent.create.after", async ({ agent }) => {
    await ready;
    await logger.recordSessionEvent({ ...agent }, "agent.create");
  });

  const removeTurnBeforeHook = server.addHook("agent.turn.before", async ({ agent, turnId }) => {
    await ready;
    await logger.recordSessionEvent({ ...agent }, "agent.turn.before", { turnId });
  });

  const removeTurnHook = server.addHook("agent.turn.after", async ({ agent, turnId, outcome }, context) => {
    await ready;
    const entries = await readTurnEntries(context?.paseo, agent.id, turnId);
    await logger.recordSessionEvent({ ...agent }, "agent.turn.after", {
      turnId,
      outcome,
      ...(entries ? { entries } : {}),
    });
  });

  const removeCloseHook = server.addHook("agent.close.after", async ({ agent }) => {
    await ready;
    await logger.recordSessionEvent({ ...agent }, "agent.close");
  });

  const removeArchiveHook = server.addHook("agent.archive.after", async ({ agent, archivedAt }) => {
    await ready;
    await logger.recordSessionEvent({ ...agent }, "agent.archive", { archivedAt });
  });

  return async () => {
    removeTurnBeforeHook();
    removeCreateHook();
    removeTurnHook();
    removeCloseHook();
    removeArchiveHook();
    await ready;
    await logger.deactivate();
  };
}
