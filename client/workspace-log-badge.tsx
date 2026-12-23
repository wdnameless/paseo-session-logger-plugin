import type { PluginWorkspaceRowBadgeItemProps } from "@getpaseo/plugin/client";
import { WorkspaceRowBadge } from "@getpaseo/plugin/client/ui";
import { useLoggerStatus } from "./queries.js";

export function WorkspaceLogBadge({ workspaceId }: PluginWorkspaceRowBadgeItemProps) {
  const { data: status } = useLoggerStatus();
  if (!status) return null;

  const count = status.savedByWorkspace[workspaceId] ?? 0;
  if (count > 0) {
    return (
      <WorkspaceRowBadge
        icon="FileText"
        label={String(count)}
        tone="muted"
        accessibilityLabel={`${count} saved session${count === 1 ? "" : "s"} logged`}
      />
    );
  }

  if (!status.enabled) {
    return (
      <WorkspaceRowBadge
        icon="FileX"
        tone="warning"
        accessibilityLabel="Session logger is paused"
      />
    );
  }

  return null;
}
