# Paseo Session Logger

Paseo Session Logger saves a local, continuously updated log for every Paseo session you choose to record. It is useful when another agent or script needs to follow a session while it runs, or when you want readable archives grouped by session name instead of opaque ids.

## What it does

Each enabled session gets its own folder named after the session title. The folder contains three files:

- `transcript.md` — a readable Markdown transcript of the conversation itself: user messages and assistant replies in order, grouped by turn. Another agent can read this single file to follow the session.
- `live.jsonl` — an append-only log with one JSON object per lifecycle event: session creation, turn start, turn completion with timeline entries, close, and archive.
- `session.json` — a summary with the session title, workspace, provider, working directory, folder path, event count, last event, last turn id, turn outcome, and the names of the transcript and live log files.

Logging is off by default for every session. A pill above the chat composer shows the state for that session. Click it to turn logging on for that session only; the dot turns green and the pill changes from Off to On. Other sessions keep their own state.

## How it works

The plugin runs a small daemon-side component that subscribes to Paseo session lifecycle hooks and handles plugin RPCs. A client-side component adds the composer pill, the sidebar control, and the settings screen.

When a session is enabled and an event arrives, the daemon appends a JSON line to `live.jsonl`, then updates `session.json` atomically. Completed turns include the timeline entries for that turn, so the raw event stream contains the full conversation and tool activity. After each completed turn the plugin also rewrites `transcript.md` with only the user messages and assistant replies in chronological order, keeping reasoning, tool calls, todos, and notifications in `live.jsonl`. Existing session folders get a `transcript.md` backfilled when the plugin starts. Writes are queued per session so order is preserved.

Folders are named from the session title. Filesystem-invalid characters are replaced, whitespace is normalized, Windows reserved names are prefixed with `Session`, and long titles are capped at 100 characters. Two sessions with the same title get ` (2)`, ` (3)`, and so on. A title change renames the folder on the next write or on startup, and older id-named folders are renamed once a title is known. A session with no title yet uses a temporary `Session <shortId>` folder.

The top-left `Session logger` control or the settings screen holds a master switch. Pausing it stops all logging; enabling a session while it is paused turns the master switch back on, so the per-session click takes effect.

## Setup

Requirements:

- Paseo daemon and app 0.21.6 or newer.
- A daemon host running Windows, macOS, or Linux.
- A writable folder for logs, outside the Paseo application directory.

No accounts, tokens, external services, or additional software are required. The plugin installs no packages while running and makes no network requests.

After the plugin is enabled on a daemon, open a chat and click the `Session log` pill above the composer. The default shared log folder is `~/.paseo/plugin-data/paseo-session-logger/session-logs` (`%USERPROFILE%\.paseo\plugin-data\paseo-session-logger\session-logs` on Windows), or under `PASEO_HOME` when that variable is set. Settings → Session Logger can change or reset the shared folder and pause logging for all sessions.

## Data access and storage

The daemon-side plugin reads session metadata and completed-turn timeline entries delivered through Paseo's plugin hooks. It writes local files only inside the log folder you choose. It does not send data over the network and has no telemetry.

Log content can include session titles, workspace and provider identifiers, working directories, user messages, assistant responses, code, tool calls, tool results, and turn outcomes. The readable conversation is in `transcript.md`; the full timeline, including reasoning and tool details, is in `live.jsonl`. Treat the log folder as sensitive: anyone with filesystem access to it, including other agents on the same machine, can read that content.

Plugins are trusted, unsandboxed code with the access of the daemon user. The source is public in the linked GitHub repository.

## Capabilities and settings

- Per-session on/off pill in each chat composer, next to the existing composer pills.
- Every session starts off; enabling a session re-arms the master switch when it was paused.
- Readable `transcript.md` conversation rebuilt after every completed turn and backfilled for existing logs.
- Raw `live.jsonl` event stream with full turn timelines for deeper inspection.
- Master pause/allow switch in the sidebar and settings.
- Shared log folder setting with reset to default.
- Validation rejects relative paths, paths inside the Paseo application directory, and collisions with folders assigned to another session.
- Optional daemon RPC methods can assign a dedicated custom folder to one session and reset it.
- Workspace badges show where saved logs exist; they stay hidden at zero.

## Limitations

- Logging only happens while the plugin is running and the session is enabled. Events from before the plugin was enabled are not backfilled.
- A session that has never been turned on writes nothing, even if the master switch is on.
- A session with no title uses a temporary fallback folder until a title is available.
- Renaming a folder can fail if another process holds files in it; the old folder remains in that case.
- There is no retention limit or cleanup schedule in the settings screen; log files grow until you remove them or move them elsewhere.
- The plugin records session data; it is not a backup, sync, or tamper-proof audit service.
- Custom per-session folders are available through the daemon RPC API, not through the settings screen.
