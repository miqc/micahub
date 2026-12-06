<p align="center">
  <img src="public/logo-micahub.png" width="120" alt="MicaHub" />
</p>

<h1 align="center">MicaHub</h1>

<p align="center">
  <em>A desktop studio for talking to a coding agent — and watching what it builds, live.</em>
</p>

<p align="center">
  <code>Tauri 2</code> · <code>Rust</code> · <code>React 19</code> · <code>TypeScript</code> · <code>WebView2</code>
</p>

---

## Overview

MicaHub puts a window where the terminal used to be: you describe what you want, the agent writes the files, and the result renders next to the conversation that asked for it.

It is also a front end for your **InferHub** account. The app keeps the model catalog and the models OMP is allowed to use in sync with the provider, exposes the agent's roles and reasoning levels as pickers, and shows what each model actually costs — per message, per turn, and per day, next to your account balance.

## How it works

```mermaid
flowchart LR
  P["Project<br/>original files"] --> A["Chat A"]
  P --> B["Chat B"]
  A --> WA["Workspace A<br/>agent working directory"]
  B --> WB["Workspace B<br/>agent working directory"]
  WA --> VA["Preview A"]
  WB --> VB["Preview B"]
```

Every chat gets its own workspace — a snapshot of the project that becomes the agent's working directory — and its own preview of what was built there, so parallel conversations never touch each other's files. The mapping is persisted on disk and validated by the backend; events from another chat are discarded.

### The agent engine (OMP)

MicaHub ships no model of its own. The work is done by **OMP**, the coding agent executable bundled with the app: the backend spawns it as a child process, writes commands to its stdin and reads a JSONL event stream from its stdout. Reasoning deltas, tool calls, file changes and usage arrive there and are translated into MicaHub's contracts before reaching the UI.

OMP also owns the conversation storage — `%USERPROFILE%\.omp\agent\sessions\` — the same directory that backs the terminal's `/resume`, so the history listed in the app and the one listed in the terminal are the same conversations.

### Models

The catalog comes from InferHub's public pricing page: model names, context windows, official prices and the reasoning levels each one supports. It is cached on disk and refreshed when stale, and the same data feeds the model picker and the cost figures.

What you pick there is your **stack** — the set of models offered inside OMP. MicaHub writes it into `providers.inferhub.models` of OMP's `models.yml`, leaving the rest of the file untouched, and applies it by restarting the session (OMP does not reload that file at runtime).

On top of that sit OMP's **roles** — `default`, `plan`, `smol`, `slow`, `vision` and others — each mapped to a model. The composer exposes the roles as modes and the reasoning level of the current model as a slider, so switching between "plan" and "execute" is one click instead of a config edit.

### Usage

Connect your InferHub API key in **Settings → Providers**. It is stored locally in `providers.json` and never returned to the interface after saving; the backend uses it to call the provider's management API.

From there the app reads the real account data: e-mail, balance, and a breakdown of requests, input/output tokens, cost and savings by model, provider × model and provider, over ranges from today to all time. In the chat itself, every finished message carries its tokens and cost, the composer shows today's spend for the current model and how much of the context window is in use, and the model picker lists each model's price per million tokens.

## Features

| | |
|---|---|
| **Real-time chat** | Reasoning and tool blocks kept separate: command, output, duration and error, expandable and in the order they happened. |
| **Models and modes** | InferHub catalog synced to OMP, stack selection, agent roles and per-model reasoning levels. |
| **Cost visibility** | Per-message tokens and cost, daily spend per model, context usage, and the full account breakdown from the provider API. |
| **Instant Preview** | HTML, CSS and JavaScript rendered in an isolated WebView2 — no server, no build step, no Node. |
| **Interface** | Markdown with KaTeX and syntax highlighting, message navigation, resizable sidebar, two conversations side by side. |

The preview is served over the internal `micahub-preview` protocol from `<workspace>/.micahub/preview`; nothing outside that mirror is served, and the page cannot reach the app's API, credentials or arbitrary files.

## Getting started

Prerequisites: **Node.js**, a stable **Rust** toolchain, and the agent engine executable installed locally.

```bash
npm install
npm run tauri dev
```

The engine path is resolved in the backend: `MICAHUB_OMP_PATH` when set, otherwise the OMP bundled with the installer, otherwise the local install under `%LOCALAPPDATA%\omp`.

## Development

```bash
npm test                        # frontend tests (node:test)
cd src-tauri && cargo test --lib  # backend tests
npm run build                   # tsc + vite build
```

## Installer and releases

```bash
npm run build:installer   # bundles OMP, builds and signs the NSIS installer + .sig
npm run latest:json       # updater manifest at .../bundle/nsis/latest.json
```

Output lands in `src-tauri/target/release/bundle/nsis/`; the version comes from `package.json`. The signing key lives outside the repo at `src-tauri/.tauri/micahub.key` and is read automatically. Pushing a `v*` tag triggers `.github/workflows/release.yml`, which rebuilds on CI and publishes a draft release with the installer, its `.sig` and `latest.json`.

The build uses the GNU toolchain declared in the root `rust-toolchain.toml`. On Windows GNU, WebView2 is linked dynamically, so `WebView2Loader.dll` (x64) must sit next to `MicaHub.exe`; `build-installer.mjs` ends by running `verify-installer.mjs`, which reads the produced NSIS package and fails the release if the DLL is missing, is not x64, or differs from the one in `target/release/`.

## Where data lives

| Path | Contents |
|---|---|
| `<project>/.micahub/workspaces/<chatId>/workspace/` | The conversation's files — the agent's working directory |
| `<project>/.micahub/workspaces/<chatId>/workspace.json` | Conversation and workspace identity, preview entry |
| `<project>/.micahub/workspaces/index.json` | Project → chat → workspace mapping |
| `%APPDATA%/com.micahub.desktop/` | Projects, titles, library, providers (API key), models and preferences |

The project's original files are never modified by the agent, and `.micahub/` is generated and kept out of version control. None of this lives in the install folder (`%LOCALAPPDATA%\MicaHub`), so updating, reinstalling or uninstalling keeps projects, conversations and credentials — the uninstaller only removes user data when "delete app data" is explicitly checked.
