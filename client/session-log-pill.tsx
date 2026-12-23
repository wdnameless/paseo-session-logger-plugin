import type {
  PluginComposerPillItemProps,
  PluginIconProps,
} from "@getpaseo/plugin/client";
import { useRpc } from "@getpaseo/plugin/client";
import { ComposerPill } from "@getpaseo/plugin/client/ui";
import { useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import { View } from "react-native";
import { setSessionLoggerEnabled } from "../shared/session-logger.js";
import {
  LOGGER_QUERY_ROOT,
  LOGGER_SESSIONS_QUERY_KEY,
  useLoggerSessions,
} from "./queries.js";

function makeIndicator(enabled: boolean, theme: PluginComposerPillItemProps["theme"]) {
  return function SessionLogIndicator({ size }: PluginIconProps) {
    const dot = Math.max(5, Math.round(size * 0.42));
    return (
      <View
        style={{
          width: size,
          height: size,
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        {enabled ? (
          <View
            style={{
              position: "absolute",
              width: size,
              height: size,
              borderRadius: size / 2,
              borderWidth: 1,
              borderColor: theme.colors.statusSuccess,
              opacity: 0.45,
            }}
          />
        ) : null}
        <View
          style={{
            width: dot,
            height: dot,
            borderRadius: dot / 2,
            backgroundColor: enabled ? theme.colors.statusSuccess : "transparent",
            borderWidth: enabled ? 0 : 1.5,
            borderColor: theme.colors.foregroundMuted,
          }}
        />
      </View>
    );
  };
}

export function SessionLogPill({ agentId, theme }: PluginComposerPillItemProps) {
  const sessionsQuery = useLoggerSessions();
  const setSessionEnabled = useRpc(setSessionLoggerEnabled);
  const queryClient = useQueryClient();
  const session = sessionsQuery.data?.sessions.find((item) => item.id === agentId);
  const enabled = session?.enabled ?? false;
  const indicator = useMemo(() => makeIndicator(enabled, theme), [enabled, theme]);

  if (!agentId) return null;

  async function toggle() {
    const updated = await setSessionEnabled({ sessionId: agentId, enabled: !enabled });
    queryClient.setQueryData(LOGGER_SESSIONS_QUERY_KEY, updated);
    await queryClient.invalidateQueries({ queryKey: LOGGER_QUERY_ROOT });
  }

  return (
    <ComposerPill
      icon={indicator}
      label={enabled ? "Session log · On" : "Session log · Off"}
      title={
        enabled
          ? "Session logging is on for this session. Click to turn it off."
          : "Session logging is off for this session. Click to turn it on."
      }
      onPress={toggle}
    />
  );
}
