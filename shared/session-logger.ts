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

export type SessionLoggerStatus = z.infer<typeof sessionLoggerStatusSchema>;
export type SessionLogInfo = z.infer<typeof sessionLogInfoSchema>;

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
