import { useRpc } from "@getpaseo/plugin/client";
import { useQuery } from "@tanstack/react-query";
import { getLoggerStatus } from "../shared/session-logger.js";

export const LOGGER_QUERY_ROOT = ["paseo-session-logger"] as const;

export function loggerStatusQueryKey(agentId?: string) {
  return [...LOGGER_QUERY_ROOT, "status", agentId ?? ""] as const;
}

export function useLoggerStatus(agentId?: string) {
  const getStatus = useRpc(getLoggerStatus);
  return useQuery({
    queryKey: loggerStatusQueryKey(agentId),
    queryFn: () => getStatus(agentId ? { agentId } : {}),
    refetchInterval: 10_000,
  });
}
