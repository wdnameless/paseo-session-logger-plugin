import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { useRpc } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import {
  resetLoggerLogDir,
  setLoggerEnabled,
  setLoggerLogDir,
  type SessionLoggerStatus,
} from "../shared/session-logger.js";
import { LOGGER_QUERY_ROOT, loggerStatusQueryKey, useLoggerStatus } from "./queries.js";

function describeError(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === "string" && error) return error;
  return "Could not update the log folder.";
}

function formatTimestamp(iso: string | null): string {
  if (!iso) return "never";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  try {
    return date.toLocaleString();
  } catch {
    return iso;
  }
}

export function SessionLoggerSettings({ theme }: PluginSurfaceProps) {
  const statusQuery = useLoggerStatus();
  const status = statusQuery.data;
  const setLogDir = useRpc(setLoggerLogDir);
  const setEnabled = useRpc(setLoggerEnabled);
  const resetLogDir = useRpc(resetLoggerLogDir);
  const queryClient = useQueryClient();

  const [draft, setDraft] = useState("");
  const [syncedSignature, setSyncedSignature] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<"save" | "reset" | "toggle" | null>(null);

  useEffect(() => {
    if (!status) return;
    const signature = `${status.logDir}\u0000${status.configuredLogDir}`;
    if (signature === syncedSignature) return;
    setDraft(status.configuredLogDir || status.logDir);
    setSyncedSignature(signature);
    setError(null);
    setNotice(null);
  }, [status, syncedSignature]);

  async function applyUpdatedStatus(updated: SessionLoggerStatus) {
    queryClient.setQueryData(loggerStatusQueryKey(), updated);
    await queryClient.invalidateQueries({ queryKey: LOGGER_QUERY_ROOT });
  }

  async function handleSave() {
    const target = draft.trim();
    if (!target) {
      setError("Enter a folder path.");
      setNotice(null);
      return;
    }
    setBusy("save");
    setError(null);
    setNotice(null);
    try {
      const updated = await setLogDir({ logDir: target });
      await applyUpdatedStatus(updated);
      setNotice("Log folder saved.");
    } catch (caught) {
      setError(describeError(caught));
    } finally {
      setBusy(null);
    }
  }

  async function handleReset() {
    setBusy("reset");
    setError(null);
    setNotice(null);
    try {
      const updated = await resetLogDir({});
      await applyUpdatedStatus(updated);
      setNotice("Using the default log folder.");
    } catch (caught) {
      setError(describeError(caught));
    } finally {
      setBusy(null);
    }
  }

  async function handleToggle() {
    if (!status) return;
    const next = !status.enabled;
    setBusy("toggle");
    setError(null);
    setNotice(null);
    try {
      const updated = await setEnabled({ enabled: next });
      await applyUpdatedStatus(updated);
      setNotice(updated.enabled ? "Session logging allowed." : "Session logging paused.");
    } catch (caught) {
      setError(describeError(caught));
    } finally {
      setBusy(null);
    }
  }

  const colors = theme.colors;
  const fontSize = theme.fontSize?.sm ?? 12;
  const fontSizeBase = theme.fontSize?.base ?? 14;
  const fontSizeHeading = theme.fontSize?.lg ?? 16;

  if (!status) {
    return (
      <View style={{ gap: 10, paddingTop: 4 }}>
        <Text
          style={{
            color: statusQuery.isError ? colors.statusDanger : colors.foregroundMuted,
            fontSize,
          }}
        >
          {statusQuery.isError ? describeError(statusQuery.error) : "Loading…"}
        </Text>
        {statusQuery.isError ? (
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              void statusQuery.refetch();
            }}
          >
            <Text style={{ color: colors.accent, fontSize, fontWeight: "500" }}>Retry</Text>
          </Pressable>
        ) : null}
      </View>
    );
  }

  const currentPath = status.configuredLogDir || status.logDir;
  const canSave = busy === null && draft.trim().length > 0 && draft.trim() !== currentPath;
  const savedSummary =
    status.savedCount === 0
      ? "No sessions saved yet"
      : `${status.savedCount} session${status.savedCount === 1 ? "" : "s"} saved · last ${formatTimestamp(status.lastSavedAt)}`;

  return (
    <View style={{ gap: 24, paddingBottom: 32 }}>
      <View
        style={{
          gap: 8,
          padding: 16,
          borderRadius: 14,
          borderWidth: 1,
          borderColor: colors.border,
          backgroundColor: colors.surface1,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <View
            style={{
              width: 8,
              height: 8,
              borderRadius: 4,
              backgroundColor: status.enabled ? colors.statusSuccess : colors.statusWarning,
            }}
          />
          <Text
            style={{
              flex: 1,
              color: colors.foreground,
              fontSize: fontSizeHeading,
              fontWeight: "600",
            }}
          >
            {status.enabled ? "Session logging is allowed" : "Session logging is paused"}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={status.enabled ? "Pause all session logging" : "Allow session logging"}
            disabled={busy !== null}
            onPress={() => {
              void handleToggle();
            }}
            style={({ pressed }) => ({
              flexDirection: "row",
              alignItems: "center",
              gap: 6,
              height: 32,
              paddingHorizontal: 12,
              borderRadius: 999,
              borderWidth: 1,
              borderColor: colors.border,
              backgroundColor: status.enabled ? colors.surface2 : colors.accent,
              opacity: pressed && busy === null ? 0.85 : 1,
            })}
          >
            <Icon
              name="Power"
              size={12}
              color={status.enabled ? colors.foreground : colors.accentForeground}
            />
            <Text
              style={{
                color: status.enabled ? colors.foreground : colors.accentForeground,
                fontSize,
                fontWeight: "600",
              }}
            >
              {busy === "toggle" ? "…" : status.enabled ? "Pause" : "Allow"}
            </Text>
          </Pressable>
        </View>
        <Text style={{ color: colors.foregroundMuted, fontSize, lineHeight: 17 }}>
          {savedSummary}
        </Text>
        <Text style={{ color: colors.foregroundMuted, fontSize, lineHeight: 17 }}>
          Turn logging on or off per session with the Session log pill above each chat composer.
        </Text>
      </View>

      <View style={{ gap: 8 }}>
        <Text
          style={{
            color: colors.foregroundMuted,
            fontSize: 11,
            fontWeight: "600",
            letterSpacing: 0.7,
          }}
        >
          LOG FOLDER
        </Text>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <TextInput
            value={draft}
            onChangeText={(text) => {
              setDraft(text);
              setError(null);
              setNotice(null);
            }}
            onSubmitEditing={() => {
              if (canSave) void handleSave();
            }}
            placeholder={status.defaultLogDir}
            placeholderTextColor={colors.foregroundMuted}
            selectionColor={colors.accent}
            autoCapitalize="none"
            autoCorrect={false}
            spellCheck={false}
            editable={busy === null}
            accessibilityLabel="Log folder path"
            style={{
              flex: 1,
              height: 40,
              paddingHorizontal: 12,
              borderRadius: 10,
              borderWidth: 1,
              borderColor: error ? colors.statusDanger : colors.border,
              backgroundColor: colors.surface1,
              color: colors.foreground,
              fontSize: fontSizeBase,
            }}
          />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Save log folder"
            disabled={!canSave}
            onPress={() => {
              void handleSave();
            }}
            style={({ pressed }) => ({
              height: 40,
              paddingHorizontal: 16,
              borderRadius: 10,
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: canSave ? colors.accent : colors.surface2,
              opacity: pressed && canSave ? 0.85 : 1,
            })}
          >
            <Text
              style={{
                color: canSave ? colors.accentForeground : colors.foregroundMuted,
                fontSize: fontSizeBase,
                fontWeight: "600",
              }}
            >
              {busy === "save" ? "Saving…" : "Save"}
            </Text>
          </Pressable>
        </View>
        {error ? (
          <Text style={{ color: colors.statusDanger, fontSize }}>{error}</Text>
        ) : notice ? (
          <Text style={{ color: colors.statusSuccess, fontSize }}>{notice}</Text>
        ) : null}
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 12,
            marginTop: 2,
          }}
        >
          <Text
            numberOfLines={1}
            ellipsizeMode="middle"
            style={{ flex: 1, color: colors.foregroundMuted, fontSize: 11 }}
          >
            Default: {status.defaultLogDir}
          </Text>
          {status.configuredLogDir ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Reset to default log folder"
              disabled={busy !== null}
              hitSlop={6}
              onPress={() => {
                void handleReset();
              }}
            >
              <Text style={{ color: colors.accent, fontSize, fontWeight: "500" }}>
                {busy === "reset" ? "Resetting…" : "Reset to default"}
              </Text>
            </Pressable>
          ) : null}
        </View>
      </View>
    </View>
  );
}
