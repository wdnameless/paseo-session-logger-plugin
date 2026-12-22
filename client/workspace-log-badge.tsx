import type { PluginWorkspaceRowBadgeItemProps } from "@getpaseo/plugin/client";
import { WorkspaceRowBadge } from "@getpaseo/plugin/client/ui";
import { useLoggerStatus } from "./queries.js";

export function WorkspaceLogBadge({ workspaceId }: PluginWorkspaceRowBadgeItemProps) {
  const { data: status } = useLoggerStatus();
  if (!status) return null;

  const count = status.savedByWorkspace[workspaceId] ?? 0;

  if (!status.enabled) {
    return (
      <WorkspaceRowBadge
        icon="FileX"
        label="Logging off"
        tone="warning"
        accessibilityLabel="Session logger is paused"
      />
    );
  }

  return (
    <WorkspaceRowBadge
      icon="ScrollText"
      label={count > 0 ? `Logs ${count}` : "Logging on"}
      tone="success"
      accessibilityLabel={
        count > 0
          ? `Session logger: ${count} saved sessions in this workspace`
          : "Session logger is on"
      }
    />
  );
}
