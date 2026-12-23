import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const sessionLogInfoSchema = z.object({
  agentId: z.string(),
  saved: z.boolean(),
  savedAt: z.string().nullable(),
  file: z.string().nullable(),
});

export const sessionLoggerStatusSchema = z.object({
  enabled: z.boolean(),
  logDir: z.string(),
  configuredLogDir: z.string(),
  defaultLogDir: z.string(),
  rotateLogs: z.boolean(),
  maxLogFiles: z.number().int(),
  savedCount: z.number().int(),
  lastSavedAt: z.string().nullable(),
  savedByWorkspace: z.record(z.string(), z.number().int()),
  session: sessionLogInfoSchema.nullable(),
});

export const sessionLoggerSessionSchema = z.object({
  id: z.string(),
  title: z.string().nullable(),
  workspaceId: z.string().nullable(),
  provider: z.string().nullable(),
  cwd: z.string().nullable(),
  enabled: z.boolean(),
  overrideEnabled: z.boolean().nullable(),
  logDir: z.string(),
  customLogDir: z.string().nullable(),
  liveLogFile: z.string(),
  savedAt: z.string().nullable(),
  hasLog: z.boolean(),
});

export const sessionLoggerSessionsSchema = z.object({
  sessions: z.array(sessionLoggerSessionSchema),
});

export type SessionLoggerStatus = z.infer<typeof sessionLoggerStatusSchema>;
export type SessionLogInfo = z.infer<typeof sessionLogInfoSchema>;
export type SessionLoggerSession = z.infer<typeof sessionLoggerSessionSchema>;
export type SessionLoggerSessions = z.infer<typeof sessionLoggerSessionsSchema>;

export const getLoggerStatus = defineRpc({
  name: "logger.status",
  input: z.object({ agentId: z.string().min(1).optional() }),
  output: sessionLoggerStatusSchema,
});

export const setLoggerEnabled = defineRpc({
  name: "logger.set-enabled",
  input: z.object({ enabled: z.boolean() }),
  output: sessionLoggerStatusSchema,
});

export const setLoggerLogDir = defineRpc({
  name: "logger.set-log-dir",
  input: z.object({ logDir: z.string().max(4096) }),
  output: sessionLoggerStatusSchema,
});

export const resetLoggerLogDir = defineRpc({
  name: "logger.reset-log-dir",
  input: z.object({}),
  output: sessionLoggerStatusSchema,
});

export const getLoggerSessions = defineRpc({
  name: "logger.sessions",
  input: z.object({}),
  output: sessionLoggerSessionsSchema,
});

export const setSessionLoggerEnabled = defineRpc({
  name: "logger.set-session-enabled",
  input: z.object({
    sessionId: z.string().min(1).max(512),
    enabled: z.boolean().nullable(),
  }),
  output: sessionLoggerSessionsSchema,
});

export const setSessionLoggerLogDir = defineRpc({
  name: "logger.set-session-log-dir",
  input: z.object({
    sessionId: z.string().min(1).max(512),
    logDir: z.string().max(4096),
  }),
  output: sessionLoggerSessionsSchema,
});

export const resetSessionLoggerLogDir = defineRpc({
  name: "logger.reset-session-log-dir",
  input: z.object({ sessionId: z.string().min(1).max(512) }),
  output: sessionLoggerSessionsSchema,
});
