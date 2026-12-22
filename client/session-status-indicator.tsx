import type { PluginChatFooterItemProps } from "@getpaseo/plugin/client";
import { useAgent } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { Pressable, Text, View } from "react-native";
import { useLoggerStatus } from "./queries.js";

function formatSavedAt(iso: string | null): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  try {
    return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  } catch {
    return iso;
  }
}

export function SessionStatusIndicator({
  agentId,
  theme,
  layout,
  openScreen,
}: PluginChatFooterItemProps) {
  const statusQuery = useLoggerStatus(agentId);
  const agentStatus = useAgent(agentId, (agent) => agent.status);
  const status = statusQuery.data;

  if (!status) return null;

  const session = status.session;
  const sessionSaved = session?.saved ?? false;
  const enabled = status.enabled;
  const dotColor = enabled ? theme.colors.statusSuccess : theme.colors.statusDanger;
  const title = enabled ? "Session logger on" : "Session logger paused";
  const stateLabel = agentStatus ? `Session ${agentStatus}` : enabled ? "Active" : "Paused";
  const detail = sessionSaved
    ? `Saved at ${formatSavedAt(session?.savedAt ?? null)}`
    : enabled
      ? "Saved to disk when this session closes"
      : "This session will not be saved";

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${title}. ${stateLabel}. ${detail}. Log folder ${status.logDir}. Open settings.`}
      onPress={() => openScreen({ screenId: "status" })}
      style={{
        marginTop: layout.compact ? 8 : 12,
        padding: layout.compact ? 10 : 12,
        borderRadius: 10,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface1,
        gap: 4,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Icon name="ScrollText" size={14} color={theme.colors.foregroundMuted} />
        <Text
          style={{ flex: 1, color: theme.colors.foreground, fontSize: 13, fontWeight: "600" }}
          numberOfLines={1}
        >
          {title}
        </Text>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: dotColor }} />
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }} numberOfLines={1}>
            {stateLabel}
          </Text>
        </View>
      </View>
      <Text
        style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}
        numberOfLines={1}
        ellipsizeMode="middle"
      >
        {status.logDir}
      </Text>
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
        }}
      >
        <Text
          style={{ flex: 1, color: theme.colors.foregroundMuted, fontSize: 12 }}
          numberOfLines={1}
        >
          {detail}
        </Text>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
          {status.savedCount} saved
        </Text>
      </View>
    </Pressable>
  );
}
