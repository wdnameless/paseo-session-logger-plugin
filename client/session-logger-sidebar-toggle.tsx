import type { PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { useRpc } from "@getpaseo/plugin/client";
import { Icon, SidebarRow } from "@getpaseo/plugin/client/ui";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { setLoggerEnabled } from "../shared/session-logger.js";
import { LOGGER_QUERY_ROOT, loggerStatusQueryKey, useLoggerStatus } from "./queries.js";

export function SessionLoggerSidebarToggle({ theme, openScreen }: PluginSidebarItemProps) {
  const statusQuery = useLoggerStatus();
  const status = statusQuery.data;
  const setEnabled = useRpc(setLoggerEnabled);
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);

  const ready = Boolean(status);
  const enabled = status?.enabled ?? true;
  const dotColor = !ready
    ? theme.colors.foregroundMuted
    : enabled
      ? theme.colors.statusSuccess
      : theme.colors.statusWarning;

  async function toggle() {
    if (!status || busy) return;
    const next = !status.enabled;
    setBusy(true);
    try {
      const updated = await setEnabled({ enabled: next });
      queryClient.setQueryData(loggerStatusQueryKey(), updated);
      await queryClient.invalidateQueries({ queryKey: LOGGER_QUERY_ROOT });
    } catch (error) {
      console.error("[paseo-session-logger] failed to toggle logging", error);
    } finally {
      setBusy(false);
    }
  }

  return (
    <SidebarRow
      icon="ScrollText"
      label="Session logger"
      onPress={() => {
        void toggle();
      }}
      trailing={
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 5,
              paddingHorizontal: 8,
              paddingVertical: 3,
              borderRadius: 999,
              borderWidth: 1,
              borderColor: theme.colors.border,
              backgroundColor: ready && enabled ? theme.colors.surface2 : "transparent",
            }}
          >
            <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: dotColor }} />
            <Text
              style={{
                color: ready && enabled ? theme.colors.foreground : theme.colors.foregroundMuted,
                fontSize: 11,
                fontWeight: "600",
              }}
            >
              {busy ? "…" : ready ? (enabled ? "On" : "Off") : "…"}
            </Text>
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Open Session Logger settings"
            hitSlop={6}
            onPress={() => openScreen({ screenId: "status" })}
            style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1, padding: 2 })}
          >
            <Icon name="Settings2" size={14} color={theme.colors.foregroundMuted} />
          </Pressable>
        </View>
      }
    />
  );
}
