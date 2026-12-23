import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { useRpc } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import {
  resetLoggerLogDir,
  resetSessionLoggerLogDir,
  setLoggerEnabled,
  setLoggerLogDir,
  setSessionLoggerEnabled,
  setSessionLoggerLogDir,
  type SessionLoggerSession,
  type SessionLoggerStatus,
} from "../shared/session-logger.js";
import {
  LOGGER_QUERY_ROOT,
  LOGGER_SESSIONS_QUERY_KEY,
  loggerStatusQueryKey,
  useLoggerSessions,
  useLoggerStatus,
} from "./queries.js";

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
  const sessionsQuery = useLoggerSessions();
  const sessions = sessionsQuery.data?.sessions ?? [];
  const setSessionEnabledRpc = useRpc(setSessionLoggerEnabled);
  const setSessionLogDirRpc = useRpc(setSessionLoggerLogDir);
  const resetSessionLogDirRpc = useRpc(resetSessionLoggerLogDir);
  const queryClient = useQueryClient();

  const [draft, setDraft] = useState("");
  const [syncedSignature, setSyncedSignature] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<"save" | "reset" | "toggle" | null>(null);
  const [editingSessionId, setEditingSessionId] = useState<string | null>(null);
  const [sessionDraft, setSessionDraft] = useState("");
  const [sessionBusy, setSessionBusy] = useState<string | null>(null);
  const [sessionError, setSessionError] = useState<string | null>(null);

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
      setNotice(updated.enabled ? "Session logging turned on." : "Session logging turned off.");
    } catch (caught) {
      setError(describeError(caught));
    } finally {
      setBusy(null);
    }
  }

  async function applyUpdatedSessions(updated: { sessions: SessionLoggerSession[] }) {
    queryClient.setQueryData(LOGGER_SESSIONS_QUERY_KEY, updated);
    await queryClient.invalidateQueries({ queryKey: LOGGER_QUERY_ROOT });
  }

  async function handleSessionToggle(session: SessionLoggerSession) {
    if (sessionBusy !== null) return;
    setSessionBusy(session.id);
    setSessionError(null);
    try {
      const updated = await setSessionEnabledRpc({ sessionId: session.id, enabled: !session.enabled });
      await applyUpdatedSessions(updated);
    } catch (caught) {
      setSessionError(describeError(caught));
    } finally {
      setSessionBusy(null);
    }
  }

  async function handleSessionFollowGlobal(sessionId: string) {
    if (sessionBusy !== null) return;
    setSessionBusy(sessionId);
    setSessionError(null);
    try {
      const updated = await setSessionEnabledRpc({ sessionId, enabled: null });
      await applyUpdatedSessions(updated);
    } catch (caught) {
      setSessionError(describeError(caught));
    } finally {
      setSessionBusy(null);
    }
  }

  async function handleSessionDirSave(sessionId: string) {
    const target = sessionDraft.trim();
    if (!target) {
      setSessionError("Enter a folder path.");
      return;
    }
    setSessionBusy(sessionId);
    setSessionError(null);
    try {
      const updated = await setSessionLogDirRpc({ sessionId, logDir: target });
      await applyUpdatedSessions(updated);
      setEditingSessionId(null);
      setSessionDraft("");
    } catch (caught) {
      setSessionError(describeError(caught));
    } finally {
      setSessionBusy(null);
    }
  }

  async function handleSessionDirReset(sessionId: string) {
    setSessionBusy(sessionId);
    setSessionError(null);
    try {
      const updated = await resetSessionLogDirRpc({ sessionId });
      await applyUpdatedSessions(updated);
      setEditingSessionId(null);
      setSessionDraft("");
    } catch (caught) {
      setSessionError(describeError(caught));
    } finally {
      setSessionBusy(null);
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
            {status.enabled ? "Session logging is on" : "Session logging is paused"}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={status.enabled ? "Turn session logging off" : "Turn session logging on"}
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
              {busy === "toggle" ? "…" : status.enabled ? "Turn off" : "Turn on"}
            </Text>
          </Pressable>
        </View>
        <Text style={{ color: colors.foregroundMuted, fontSize, lineHeight: 17 }}>
          {savedSummary}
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

      <View style={{ gap: 8 }}>
        <Text
          style={{
            color: colors.foregroundMuted,
            fontSize: 11,
            fontWeight: "600",
            letterSpacing: 0.7,
          }}
        >
          SESSIONS
        </Text>
        {sessions.length === 0 ? (
          <Text style={{ color: colors.foregroundMuted, fontSize }}>
            {sessionsQuery.isLoading ? "Loading sessions…" : "No sessions yet."}
          </Text>
        ) : (
          sessions.map((session) => {
            const sessionIsBusy = sessionBusy === session.id;
            const isEditing = editingSessionId === session.id;
            const title = session.title?.trim() || `Session ${session.id.slice(0, 8)}`;
            const meta = [session.id, session.provider, session.workspaceId]
              .filter((part): part is string => Boolean(part))
              .join(" · ");
            const canSaveSessionDir =
              !sessionIsBusy && sessionBusy === null && sessionDraft.trim().length > 0;

            return (
              <View
                key={session.id}
                style={{
                  gap: 8,
                  padding: 12,
                  borderRadius: 12,
                  borderWidth: 1,
                  borderColor: colors.border,
                  backgroundColor: colors.surface1,
                }}
              >
                <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                  <View
                    style={{
                      width: 6,
                      height: 6,
                      borderRadius: 3,
                      backgroundColor: session.enabled
                        ? colors.statusSuccess
                        : colors.statusWarning,
                    }}
                  />
                  <View style={{ flex: 1, gap: 2 }}>
                    <Text
                      numberOfLines={1}
                      style={{
                        color: colors.foreground,
                        fontSize: fontSizeBase,
                        fontWeight: "600",
                      }}
                    >
                      {title}
                    </Text>
                    <Text
                      numberOfLines={1}
                      style={{ color: colors.foregroundMuted, fontSize: 11 }}
                    >
                      {meta}
                    </Text>
                  </View>
                  {session.overrideEnabled !== null ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="Follow global logging switch"
                      disabled={sessionBusy !== null}
                      hitSlop={6}
                      onPress={() => {
                        void handleSessionFollowGlobal(session.id);
                      }}
                    >
                      <Text style={{ color: colors.accent, fontSize: 11, fontWeight: "500" }}>
                        Follow global
                      </Text>
                    </Pressable>
                  ) : null}
                  <Pressable
                    accessibilityRole="switch"
                    accessibilityState={{ checked: session.enabled, disabled: sessionIsBusy }}
                    accessibilityLabel={`${session.enabled ? "Turn off" : "Turn on"} logging for ${title}`}
                    disabled={sessionBusy !== null}
                    onPress={() => {
                      void handleSessionToggle(session);
                    }}
                    style={({ pressed }) => ({
                      alignItems: "center",
                      justifyContent: "center",
                      height: 28,
                      paddingHorizontal: 10,
                      borderRadius: 999,
                      borderWidth: 1,
                      borderColor: colors.border,
                      backgroundColor: session.enabled ? colors.surface2 : colors.accent,
                      opacity: pressed && sessionBusy === null ? 0.85 : 1,
                    })}
                  >
                    <Text
                      style={{
                        color: session.enabled ? colors.foreground : colors.accentForeground,
                        fontSize,
                        fontWeight: "600",
                      }}
                    >
                      {sessionIsBusy ? "…" : session.enabled ? "On" : "Off"}
                    </Text>
                  </Pressable>
                </View>

                <Text
                  numberOfLines={1}
                  ellipsizeMode="middle"
                  style={{ color: colors.foregroundMuted, fontSize: 11 }}
                >
                  {session.logDir}
                </Text>

                {isEditing ? (
                  <View style={{ gap: 6 }}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                      <TextInput
                        value={sessionDraft}
                        onChangeText={(text) => {
                          setSessionDraft(text);
                          setSessionError(null);
                        }}
                        onSubmitEditing={() => {
                          if (canSaveSessionDir) void handleSessionDirSave(session.id);
                        }}
                        placeholder={session.logDir}
                        placeholderTextColor={colors.foregroundMuted}
                        selectionColor={colors.accent}
                        autoCapitalize="none"
                        autoCorrect={false}
                        spellCheck={false}
                        editable={sessionBusy === null}
                        accessibilityLabel={`Log folder for ${title}`}
                        style={{
                          flex: 1,
                          height: 36,
                          paddingHorizontal: 10,
                          borderRadius: 9,
                          borderWidth: 1,
                          borderColor: sessionError ? colors.statusDanger : colors.border,
                          backgroundColor: colors.surface0,
                          color: colors.foreground,
                          fontSize,
                        }}
                      />
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel="Save session log folder"
                        disabled={!canSaveSessionDir}
                        onPress={() => {
                          void handleSessionDirSave(session.id);
                        }}
                        style={({ pressed }) => ({
                          height: 36,
                          paddingHorizontal: 12,
                          borderRadius: 9,
                          alignItems: "center",
                          justifyContent: "center",
                          backgroundColor: canSaveSessionDir ? colors.accent : colors.surface2,
                          opacity: pressed && canSaveSessionDir ? 0.85 : 1,
                        })}
                      >
                        <Text
                          style={{
                            color: canSaveSessionDir
                              ? colors.accentForeground
                              : colors.foregroundMuted,
                            fontSize,
                            fontWeight: "600",
                          }}
                        >
                          {sessionIsBusy ? "…" : "Save"}
                        </Text>
                      </Pressable>
                    </View>
                    <View
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 12,
                      }}
                    >
                      <Pressable
                        accessibilityRole="button"
                        disabled={sessionBusy !== null}
                        hitSlop={6}
                        onPress={() => {
                          setEditingSessionId(null);
                          setSessionDraft("");
                          setSessionError(null);
                        }}
                      >
                        <Text style={{ color: colors.foregroundMuted, fontSize, fontWeight: "500" }}>
                          Cancel
                        </Text>
                      </Pressable>
                      {session.customLogDir ? (
                        <Pressable
                          accessibilityRole="button"
                          disabled={sessionBusy !== null}
                          hitSlop={6}
                          onPress={() => {
                            void handleSessionDirReset(session.id);
                          }}
                        >
                          <Text style={{ color: colors.accent, fontSize, fontWeight: "500" }}>
                            Use default folder
                          </Text>
                        </Pressable>
                      ) : null}
                    </View>
                  </View>
                ) : (
                  <View
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 12,
                    }}
                  >
                    <Pressable
                      accessibilityRole="button"
                      disabled={sessionBusy !== null}
                      hitSlop={6}
                      onPress={() => {
                        setEditingSessionId(session.id);
                        setSessionDraft(session.customLogDir || session.logDir);
                        setSessionError(null);
                      }}
                    >
                      <Text style={{ color: colors.accent, fontSize, fontWeight: "500" }}>
                        Change folder
                      </Text>
                    </Pressable>
                    <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>
                      {session.customLogDir ? "Custom folder" : "Default folder"}
                    </Text>
                  </View>
                )}
                {isEditing && sessionError ? (
                  <Text style={{ color: colors.statusDanger, fontSize }}>{sessionError}</Text>
                ) : null}
              </View>
            );
          })
        )}
        {!editingSessionId && sessionError ? (
          <Text style={{ color: colors.statusDanger, fontSize }}>{sessionError}</Text>
        ) : null}
      </View>
    </View>
  );
}
