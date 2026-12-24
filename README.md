# Paseo Session Logger

A community plugin for [Paseo](https://paseo.sh) that records each session into its own folder named after the session title. Logging is opt-in per session and is toggled directly from the chat composer.

![Session log pill and per-session folders](assets/screenshot.png)

## What it does

Paseo Session Logger writes a local, continuously updated record of every session you enable:

- One folder per session, named after the session title instead of a raw UUID.
- `transcript.md` — the readable conversation itself: user messages and assistant replies in order, grouped by turn. Another agent can read this one file to understand the session.
- `live.jsonl` — an append-only log with one JSON object per lifecycle event, updated while the session runs.
- `session.json` — a readable summary with the session title, workspace, provider, folder path, event count, last event, and turn outcome.
- A `Session log · Off / On` pill above each chat composer. Every session starts off; click the pill to enable or disable logging for that session only.
- A global settings screen for the master switch and the shared log folder.

The logs are meant to be read by people and by other agents. `transcript.md` contains the clean conversation text (user and assistant messages), while `live.jsonl` keeps the full event stream including tool calls, reasoning, todos, and raw timeline entries. Existing session folders get a `transcript.md` backfilled on startup.

## How it works

The plugin has two parts:

- `index.server.ts` runs in the Paseo daemon. It subscribes to `agent.create.after`, `agent.turn.before`, `agent.turn.after`, `agent.close.after`, and `agent.archive.after`, and handles the plugin RPCs.
- `index.client.tsx` runs in the Paseo app. It adds the composer pill, the sidebar master toggle, workspace log badges, and the Settings → Session Logger screen.

### Per-session behavior

- Each session starts disabled. Nothing is written until you turn its composer pill on.
- Clicking `Session log · Off` turns that one session on; the dot turns green and the pill reads `Session log · On`. Click again to turn it off.
- Switching to another session shows that session's own state; sessions where you never enabled logging stay off.
- The master switch in the top-left sidebar (`Session logger`) or in Settings pauses or allows logging globally. Enabling a session while the master is paused re-arms the master, so the click visibly takes effect.

### Folder names

Default session folders live under the shared log folder and use the session title:

- Filesystem-invalid characters are replaced, whitespace is normalized, and Windows reserved names are prefixed with `Session`.
- Long titles are capped at 100 characters.
- If two sessions share a title, later folders get ` (2)`, ` (3)`, and so on. The suffix stays stable across reloads.
- Changing a session title renames its folder on the next write or startup refresh, and existing id-named folders are migrated to the title when the title is known.
- Sessions whose title has not arrived yet use a temporary `Session <shortId>` folder.

### Log files

```text
<shared log folder>/
  ПРоаназириуй наш модуль интервью и скажи что лишнее и что он/
    transcript.md
    live.jsonl
    session.json
  https - github.com - microsoft - FreeHand/
    transcript.md
    live.jsonl
    session.json
```

`transcript.md` is a Markdown document with a short session header and one section per turn, showing every non-empty `user_message` and `assistant_message` in chronological order. Example:

```markdown
# Привет

## Turn 1

**User** — 2026-12-23T19:10:52.071Z:

Проанализируй собранные данные…

**Assistant** — 2026-12-23T19:11:23.733Z:

# Анализ рынка и ТЗ…

…
```

Technical entries such as `reasoning`, `tool_call`, `todo`, and `notification` are not copied into `transcript.md`; they stay in `live.jsonl`. `session.json` includes `"transcript": "transcript.md"` and `"liveLog": "live.jsonl"` so a reader can find both files.

`live.jsonl` contains one JSON object per event: `agent.create`, `agent.turn.before`, `agent.turn.after` (with the turn's `entries` timeline), `agent.close`, and `agent.archive`. `session.json` is written atomically and stores the latest summary, including `firstSeenAt`, `updatedAt`, `lastEvent`, `eventCount`, `lastTurnId`, `lastOutcome`, `transcript`, and `closedAt` / `archivedAt` when those events occurred.

## Usage

1. Open a chat in Paseo and look at the pill row above the message composer, next to `Detailed` and `Skills`.
2. Click `Session log · Off` to turn logging on for that session. The dot turns green and the label becomes `Session log · On`.
3. Find the folder under the shared log folder and open `transcript.md` for the readable conversation; `live.jsonl` has the full technical event stream. The default on Windows is:

   ```text
   C:\Users\<you>\.paseo\plugin-data\paseo-session-logger\session-logs
   ```

   On macOS and Linux it is under `~/.paseo/plugin-data/paseo-session-logger/session-logs`. If `PASEO_HOME` is set, that home is used instead of `~/.paseo`.
4. Open **Settings → Session Logger** (or click the sliders icon in the sidebar row) to change the shared log folder or pause all logging. The screen also shows how many sessions have saved logs.

The plugin refuses a shared folder inside the Paseo application directory because Paseo updates replace that directory. Use a folder outside the app, such as `D:\session logs`.

### Per-session custom folders (plugin RPC)

For advanced setups, the daemon API includes `logger.set-session-log-dir` and `logger.reset-session-log-dir` to give one session a dedicated folder outside the shared folder. Paths are validated (absolute, writable, outside the Paseo app folder, not shared with another session or the shared root). The composer toggle and settings screen are the normal way to control logging.

### RPC reference

| RPC | Purpose |
| --- | --- |
| `logger.status` | Current global status, shared folder, saved counts, and optional session info |
| `logger.set-enabled` | Pause or allow logging globally |
| `logger.set-log-dir` / `logger.reset-log-dir` | Change or reset the shared log folder |
| `logger.sessions` | List known sessions with effective on/off state, folder, and saved flag |
| `logger.set-session-enabled` | Turn a single session on or off (`enabled: true / false / null`) |
| `logger.set-session-log-dir` / `logger.reset-session-log-dir` | Set or clear a session's dedicated folder |

## Compatibility

- Paseo daemon and app **0.21.6 or newer** (`requirements.paseo`).
- Server side uses only Node.js built-ins. Client side uses React Native primitives and host-provided UI modules, so the pill and settings work in desktop and compact/mobile layouts.
- Windows, macOS, and Linux daemon hosts; Windows reserved names and invalid characters are handled.
- No network access, accounts, tokens, or external tools are required.

## Data access and privacy

- The plugin reads session metadata and completed-turn timelines through Paseo's plugin hooks, and writes files under the log folder you choose.
- Logs are stored locally on the daemon machine. The plugin makes no network requests and has no telemetry.
- Log content can include prompts, assistant responses, code, tool calls, tool results, working directories, and session titles. Treat the log folder as sensitive and restrict access to it.
- Plugins are trusted, unsandboxed code with daemon-user filesystem access. Review the source before enabling it.

## Development

```bash
npm install
npm run typecheck
npm test
npm run build
```

Install a checkout on the daemon machine with `paseo plugin install /absolute/path/to/paseo-session-logger`, then reload after changes with `paseo plugin reload paseo-session-logger`. On Windows, invoke the bundled CLI through `Paseo.exe` with `ELECTRON_RUN_AS_NODE=1 PASEO_NODE_ENV=production` when a stale global shim is on `PATH`.

The test suite covers transcript building/backfill, folder naming, sanitization, collisions, title changes, legacy-folder migration, Paseo title refresh, per-session toggles, custom folders, path validation, and live-file writing. It runs with Vitest (`npm test`).
