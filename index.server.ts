import type { PluginServerContext } from "@getpaseo/plugin/server";
import { SessionLogger } from "./server/session-logger.js";

export default function contribute(server: PluginServerContext) {
  const logger = new SessionLogger();
  void logger.activate().catch((error) => {
    console.error("[paseo-session-logger] failed to initialize log directory", error);
  });

  const removeCloseHook = server.addHook("agent.close.after", async ({ agent }) => {
    await logger.onSessionEnd({
      ...agent,
      event: "agent.close",
      recordedAt: new Date().toISOString(),
    });
  });

  const removeArchiveHook = server.addHook("agent.archive.after", async ({ agent, archivedAt }) => {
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
    await logger.deactivate();
  };
}
