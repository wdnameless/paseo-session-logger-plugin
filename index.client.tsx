import type { PluginClientContext } from "@getpaseo/plugin/client";
import { SessionLoggerSettings } from "./client/session-logger-settings.js";
import { SessionLoggerSidebarToggle } from "./client/session-logger-sidebar-toggle.js";
import { SessionStatusIndicator } from "./client/session-status-indicator.js";
import { WorkspaceLogBadge } from "./client/workspace-log-badge.js";

export default function contribute(client: PluginClientContext) {
  const cleanups: Array<() => void | Promise<void>> = [];

  cleanups.push(
    client.addSidebarHeaderItem({
      id: "session-logger-toggle",
      title: "Session Logger",
      Component: SessionLoggerSidebarToggle,
    }),
  );

  cleanups.push(
    client.addSettingsScreen({
      id: "session-logger-settings",
      title: "Session Logger",
      icon: "ScrollText",
      Component: SessionLoggerSettings,
    }),
  );

  cleanups.push(
    client.addScreen({
      id: "status",
      title: "Session Logger",
      Component: SessionLoggerSettings,
    }),
  );

  cleanups.push(
    client.addCommandCenterItem({
      id: "session-logger-settings",
      title: "Session Logger settings",
      icon: "ScrollText",
      keywords: ["logs", "log folder", "session logger"],
      context: "global",
      onSelect({ openSettings }) {
        openSettings("session-logger-settings");
      },
    }),
  );

  if (typeof client.addWorkspaceRowBadgeItem === "function") {
    cleanups.push(
      client.addWorkspaceRowBadgeItem({
        id: "session-logger-badge",
        title: "Session Logger",
        icon: "ScrollText",
        Component: WorkspaceLogBadge,
      }),
    );
  }

  if (typeof client.addChatFooterItem === "function") {
    cleanups.push(
      client.addChatFooterItem({
        id: "session-logger-status",
        Component: SessionStatusIndicator,
      }),
    );
  }

  return () => {
    for (const cleanup of cleanups) {
      void cleanup();
    }
  };
}
