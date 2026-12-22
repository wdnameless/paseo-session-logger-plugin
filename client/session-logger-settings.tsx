import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { useRpc } from "@getpaseo/plugin/client";
import {
  SettingsAction,
  SettingsCard,
  SettingsInput,
  SettingsRow,
  SettingsSection,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Text, View } from "react-native";
import {
  resetLoggerLogDir,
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
  if (!iso) return "Never";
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
  const resetLogDir = useRpc(resetLoggerLogDir);
  const queryClient = useQueryClient();
  const toast = useToast();

  const [draft, setDraft] = useState("");
  const [syncedSignature, setSyncedSignature] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"save" | "reset" | null>(null);

  useEffect(() => {
    if (!status) return;
    const signature = `${status.logDir}\u0000${status.configuredLogDir}`;
    if (signature === syncedSignature) return;
    setDraft(status.configuredLogDir || status.logDir);
    setSyncedSignature(signature);
    setError(null);
  }, [status, syncedSignature]);

  async function applyUpdatedStatus(updated: SessionLoggerStatus) {
    queryClient.setQueryData(loggerStatusQueryKey(), updated);
    await queryClient.invalidateQueries({ queryKey: LOGGER_QUERY_ROOT });
  }

  async function handleSave() {
    const target = draft.trim();
    if (!target) {
      setError("Enter a folder path.");
      return;
    }
    setBusy("save");
    setError(null);
    try {
      const updated = await setLogDir({ logDir: target });
      await applyUpdatedStatus(updated);
      toast.show("Log folder updated", { variant: "success" });
    } catch (caught) {
      const message = describeError(caught);
      setError(message);
      toast.error(message);
    } finally {
      setBusy(null);
    }
  }

  async function handleReset() {
    setBusy("reset");
    setError(null);
    try {
      const updated = await resetLogDir({});
      await applyUpdatedStatus(updated);
      toast.show("Using the default log folder", { variant: "success" });
    } catch (caught) {
      const message = describeError(caught);
      setError(message);
      toast.error(message);
    } finally {
      setBusy(null);
    }
  }

  if (!status) {
    return (
      <View style={{ gap: 20, paddingBottom: 24 }}>
        <SettingsSection title="Session Logger">
          <SettingsCard>
            <SettingsRow
              label={statusQuery.isError ? "Could not load status" : "Loading status…"}
              hint={statusQuery.isError ? describeError(statusQuery.error) : undefined}
            />
            {statusQuery.isError ? (
              <SettingsAction
                label="Connection"
                actionLabel="Retry"
                onPress={() => {
                  void statusQuery.refetch();
                }}
              />
            ) : null}
          </SettingsCard>
        </SettingsSection>
      </View>
    );
  }

  return (
    <View style={{ gap: 20, paddingBottom: 24 }}>
      <SettingsSection title="Status" info="Live status reported by the Paseo daemon.">
        <SettingsCard>
          <SettingsRow
            label="Logging"
            hint={
              status.enabled
                ? "Sessions are saved when they close or are archived."
                : "Session logging is paused."
            }
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <View
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: 4,
                  backgroundColor: status.enabled
                    ? theme.colors.statusSuccess
                    : theme.colors.statusDanger,
                }}
              />
              <Text style={{ color: theme.colors.foreground, fontSize: 14 }}>
                {status.enabled ? "Enabled" : "Paused"}
              </Text>
            </View>
          </SettingsRow>
          <SettingsRow label="Current folder" hint={status.logDir} />
          <SettingsRow
            label="Saved sessions"
            hint={`${status.savedCount} file${status.savedCount === 1 ? "" : "s"} · last ${formatTimestamp(status.lastSavedAt)}`}
          />
          {status.session ? (
            <SettingsRow
              label="This session"
              hint={
                status.session.saved
                  ? `Saved ${formatTimestamp(status.session.savedAt)}`
                  : "Not saved yet — saved when the session closes."
              }
            />
          ) : null}
        </SettingsCard>
      </SettingsSection>

      <SettingsSection
        title="Log folder"
        info="Full path on the daemon machine. The folder is created if it does not exist."
      >
        <SettingsCard>
          <SettingsInput
            key={syncedSignature ?? "synced"}
            label="Folder path"
            hint={`Default: ${status.defaultLogDir}`}
            initialValue={status.configuredLogDir || status.logDir}
            onChangeText={(text) => {
              setDraft(text);
              setError(null);
            }}
            placeholder={status.defaultLogDir}
            error={error}
            disabled={busy !== null}
          />
          <SettingsAction
            label="Save folder path"
            actionLabel={busy === "save" ? "Saving…" : "Save"}
            onPress={() => {
              void handleSave();
            }}
            disabled={busy !== null || draft.trim().length === 0}
          />
          <SettingsAction
            label="Default folder"
            actionLabel={busy === "reset" ? "Resetting…" : "Use default"}
            onPress={() => {
              void handleReset();
            }}
            disabled={busy !== null || !status.configuredLogDir}
          />
        </SettingsCard>
      </SettingsSection>
    </View>
  );
}
