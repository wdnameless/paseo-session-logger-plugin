import * as fs from "node:fs/promises";
import { homedir } from "node:os";
import * as path from "node:path";

function expandHome(input: string): string {
  if (input === "~") return homedir();
  if (input.startsWith("~/") || input.startsWith("~\\")) {
    return path.join(homedir(), input.slice(2));
  }
  return input;
}

function toNativePath(input: string): string {
  // Accept git-bash style paths such as /c/Users/name/logs on Windows.
  if (process.platform === "win32") {
    const match = /^\/([A-Za-z])\/(.*)$/.exec(input);
    if (match && match[1] && match[2] !== undefined) {
      return `${match[1].toUpperCase()}:\\${match[2].replace(/\//g, "\\")}`;
    }
  }
  return input;
}

/**
 * Paseo updates and reinstalls replace its application directory, removing
 * anything stored inside it. Logs must live outside this directory.
 */
export function isInsidePaseoAppDir(dir: string): boolean {
  const execPath = process.execPath;
  if (!execPath) return false;
  const appDir = path.dirname(execPath);
  const relative = path.relative(appDir, path.resolve(dir));
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

/**
 * Validates a user-supplied log folder path on the daemon host, creates it when
 * missing, and verifies that the daemon can actually write into it.
 */
export async function resolveLogDir(input: string): Promise<string> {
  const trimmed = toNativePath(expandHome(input.trim()));
  if (!trimmed) {
    throw new Error("Log folder path cannot be empty.");
  }
  if (trimmed.includes("\0")) {
    throw new Error("Log folder path contains invalid characters.");
  }
  if (!path.isAbsolute(trimmed)) {
    throw new Error(
      "Log folder path must be absolute, for example C:\\Users\\you\\session-logs or /home/you/session-logs.",
    );
  }

  const resolved = path.resolve(trimmed);
  if (isInsidePaseoAppDir(resolved)) {
    throw new Error(
      `Log folder must be outside the Paseo app folder (${path.dirname(process.execPath)}): Paseo updates replace that folder.`,
    );
  }

  try {
    await fs.mkdir(resolved, { recursive: true });
    const stats = await fs.stat(resolved);
    if (!stats.isDirectory()) {
      throw new Error("path is not a directory");
    }
    const probe = path.join(
      resolved,
      `.paseo-session-logger-write-test-${process.pid}-${Date.now()}`,
    );
    await fs.writeFile(probe, "", "utf-8");
    await fs.unlink(probe);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Cannot use "${resolved}" for logs: ${detail}`);
  }
  return resolved;
}
