import * as path from "node:path";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  clearConfig,
  loadConfig,
  saveConfig,
  type SessionLoggerConfigFile,
  type SessionLoggerOverrideFile,
} from "./server/config-store.js";
import { isInsidePaseoAppDir, resolveLogDir } from "./server/log-dir.js";
import { defaultLogDir, SessionLogger } from "./server/session-logger.js";
import { readTurnEntries } from "./server/turn-timeline.js";
import {
  getLoggerSessions,
  getLoggerStatus,
  resetLoggerLogDir,
  resetSessionLoggerLogDir,
  setLoggerEnabled,
  setLoggerLogDir,
  setSessionLoggerEnabled,
  setSessionLoggerLogDir,
  type SessionLoggerStatus,
} from "./shared/session-logger.js";

function samePath(a: string, b: string): boolean {
  const left = path.resolve(a);
  const right = path.resolve(b);
  return process.platform === "win32"
    ? left.toLowerCase() === right.toLowerCase()
    : left === right;
}

export default function contribute(server: PluginServerContext) {
  const logger = new SessionLogger();
  let configuredLogDir = "";
  let currentConfig: SessionLoggerConfigFile = {};

  const persistConfig = async (config: SessionLoggerConfigFile): Promise<void> => {
    if (Object.keys(config).length === 0) {
      await clearConfig();
    } else {
      await saveConfig(config);
    }
  };

  const ready = (async () => {
    currentConfig = await loadConfig();
    if (currentConfig.logDir && isInsidePaseoAppDir(currentConfig.logDir)) {
      console.warn(
        `[paseo-session-logger] ignoring log folder inside the Paseo app directory: ${currentConfig.logDir}`,
      );
      const next: SessionLoggerConfigFile = { ...currentConfig };
      delete next.logDir;
      try {
        await persistConfig(next);
      } catch (error) {
        console.error("[paseo-session-logger] failed to clear unsafe log folder", error);
      }
      currentConfig = next;
    } else if (currentConfig.logDir) {
      configuredLogDir = currentConfig.logDir;
      await logger.useLogDir(currentConfig.logDir);
    }

    const overrides: Record<string, SessionLoggerOverrideFile> = {
      ...(currentConfig.sessions ?? {}),
    };
    let sessionsChanged = false;
    const sharedDir = configuredLogDir || defaultLogDir();
    const seenSessionDirs = new Map<string, string>();
    for (const [sessionId, rawOverride] of Object.entries(overrides)) {
      const override: SessionLoggerOverrideFile = { ...rawOverride };
      if (override.logDir) {
        const key =
          process.platform === "win32"
            ? path.resolve(override.logDir).toLowerCase()
            : path.resolve(override.logDir);
        if (isInsidePaseoAppDir(override.logDir)) {
          console.warn(
            `[paseo-session-logger] ignoring log folder inside the Paseo app directory for session ${sessionId}: ${override.logDir}`,
          );
          delete override.logDir;
          sessionsChanged = true;
        } else if (samePath(override.logDir, sharedDir)) {
          console.warn(
            `[paseo-session-logger] session ${sessionId} cannot use the shared log folder; using its default folder`,
          );
          delete override.logDir;
          sessionsChanged = true;
        } else if (seenSessionDirs.has(key)) {
          console.warn(
            `[paseo-session-logger] session ${sessionId} shares a log folder with ${seenSessionDirs.get(key)}; using its default folder`,
          );
          delete override.logDir;
          sessionsChanged = true;
        } else {
          seenSessionDirs.set(key, sessionId);
        }
      }
      if (Object.keys(override).length === 0) {
        delete overrides[sessionId];
        sessionsChanged = true;
      } else {
        overrides[sessionId] = override;
      }
    }
    if (sessionsChanged) {
      const next: SessionLoggerConfigFile = { ...currentConfig };
      if (Object.keys(overrides).length > 0) next.sessions = overrides;
      else delete next.sessions;
      currentConfig = next;
      try {
        await persistConfig(currentConfig);
      } catch (error) {
        console.error("[paseo-session-logger] failed to save cleaned session settings", error);
      }
    } else {
      currentConfig.sessions = Object.keys(overrides).length > 0 ? overrides : undefined;
      if (!currentConfig.sessions) delete currentConfig.sessions;
    }

    await logger.applySessionOverrides(overrides);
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

  const sessionsResponse = () => ({ sessions: logger.listSessions() });

  const nextConfigWithSession = (
    sessionId: string,
    update: (override: SessionLoggerOverrideFile) => void,
  ): SessionLoggerConfigFile => {
    const sessions: Record<string, SessionLoggerOverrideFile> = {
      ...(currentConfig.sessions ?? {}),
    };
    const override: SessionLoggerOverrideFile = { ...(sessions[sessionId] ?? {}) };
    update(override);
    if (Object.keys(override).length === 0) {
      delete sessions[sessionId];
    } else {
      sessions[sessionId] = override;
    }
    const next: SessionLoggerConfigFile = { ...currentConfig };
    if (Object.keys(sessions).length === 0) delete next.sessions;
    else next.sessions = sessions;
    return next;
  };

  server.handle(getLoggerStatus, async ({ agentId }, context) => {
    await ready;
    await logger.syncTitlesFromPaseo(context?.paseo);
    return buildStatus(agentId);
  });

  server.handle(setLoggerEnabled, async ({ enabled }) => {
    await ready;
    const next: SessionLoggerConfigFile = { ...currentConfig, enabled };
    await persistConfig(next);
    currentConfig = next;
    logger.setEnabled(enabled);
    return buildStatus();
  });

  server.handle(setLoggerLogDir, async ({ logDir }) => {
    await ready;
    const resolved = await resolveLogDir(logDir);
    for (const summary of logger.listSessions()) {
      if (summary.customLogDir && samePath(summary.customLogDir, resolved)) {
        throw new Error(`That folder is assigned to session ${summary.id}; choose another shared log folder.`);
      }
    }
    const next: SessionLoggerConfigFile = { ...currentConfig, logDir: resolved };
    await persistConfig(next);
    currentConfig = next;
    configuredLogDir = resolved;
    await logger.useLogDir(resolved);
    return buildStatus();
  });

  server.handle(resetLoggerLogDir, async () => {
    await ready;
    const next: SessionLoggerConfigFile = { ...currentConfig };
    delete next.logDir;
    await persistConfig(next);
    currentConfig = next;
    configuredLogDir = "";
    await logger.useLogDir(defaultLogDir());
    return buildStatus();
  });

  server.handle(getLoggerSessions, async (_input, context) => {
    await ready;
    await logger.syncTitlesFromPaseo(context?.paseo);
    return sessionsResponse();
  });

  server.handle(setSessionLoggerEnabled, async ({ sessionId, enabled }) => {
    await ready;
    logger.noteSession({ id: sessionId });
    let next = nextConfigWithSession(sessionId, (override) => {
      if (enabled === null) delete override.enabled;
      else override.enabled = enabled;
    });
    if (enabled === true && next.enabled === false) {
      next = { ...next, enabled: true };
    }
    await persistConfig(next);
    currentConfig = next;
    if (enabled === true && !logger.isEnabled()) {
      logger.setEnabled(true);
    }
    await logger.applySessionOverrides(currentConfig.sessions ?? {});
    return sessionsResponse();
  });

  server.handle(setSessionLoggerLogDir, async ({ sessionId, logDir }) => {
    await ready;
    logger.noteSession({ id: sessionId });
    const resolved = await resolveLogDir(logDir);
    const sharedDir = configuredLogDir || defaultLogDir();
    if (samePath(resolved, sharedDir)) {
      throw new Error("Choose a dedicated folder for this session; it cannot be the shared log folder.");
    }
    for (const summary of logger.listSessions()) {
      if (summary.id === sessionId) continue;
      if (samePath(logger.getSessionLogDir(summary.id), resolved)) {
        throw new Error(`That folder is already used by session ${summary.id}.`);
      }
    }
    const next = nextConfigWithSession(sessionId, (override) => {
      override.logDir = resolved;
    });
    await persistConfig(next);
    currentConfig = next;
    await logger.applySessionOverrides(currentConfig.sessions ?? {});
    return sessionsResponse();
  });

  server.handle(resetSessionLoggerLogDir, async ({ sessionId }) => {
    await ready;
    logger.noteSession({ id: sessionId });
    const next = nextConfigWithSession(sessionId, (override) => {
      delete override.logDir;
    });
    await persistConfig(next);
    currentConfig = next;
    await logger.applySessionOverrides(currentConfig.sessions ?? {});
    return sessionsResponse();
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
    logger.noteSession({ ...agent });
    const entries = logger.isSessionEnabled(agent.id)
      ? await readTurnEntries(context?.paseo, agent.id, turnId)
      : null;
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
