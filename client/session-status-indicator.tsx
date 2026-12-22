import type { PluginChatFooterItemProps } from "@getpaseo/plugin/client";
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
  const status = statusQuery.data;

  if (!status) return null;

  const session = status.session;
  const sessionSaved = session?.saved ?? false;
  const enabled = status.enabled;
  const dotColor = !enabled
    ? theme.colors.statusWarning
    : sessionSaved
      ? theme.colors.statusSuccess
      : theme.colors.accent;
  const stateLabel = !enabled
    ? "Paused"
    : sessionSaved
      ? `Saved${session?.savedAt ? ` · ${formatSavedAt(session.savedAt)}` : ""}`
      : "Saves on close";
  const fontSize = theme.fontSize?.sm ?? 12;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Session logger: ${stateLabel}. Open settings.`}
      onPress={() => openScreen({ screenId: "status" })}
      style={({ pressed }) => ({
        alignSelf: "flex-start",
        maxWidth: "100%",
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        marginTop: layout.compact ? 8 : 10,
        marginBottom: 2,
        paddingVertical: 6,
        paddingLeft: 10,
        paddingRight: 8,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: pressed ? theme.colors.surface2 : theme.colors.surface1,
      })}
    >
      <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: dotColor }} />
      <Text
        numberOfLines={1}
        style={{ color: theme.colors.foreground, fontSize, fontWeight: "500" }}
      >
        Session logger
      </Text>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize }}>·</Text>
      <Text
        numberOfLines={1}
        style={{ color: theme.colors.foregroundMuted, fontSize, flexShrink: 1 }}
      >
        {stateLabel}
      </Text>
      <Icon name="ChevronRight" size={13} color={theme.colors.foregroundMuted} />
    </Pressable>
  );
}
