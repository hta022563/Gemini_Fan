<p align="center">
  <img src="src/gemini_fan/ui/logo.png" alt="Gemini Fan Logo" width="110" height="110" />
</p>

<h1 align="center">Gemini Fan</h1>

**Gemini Fan** is a hardened local [Model Context Protocol (MCP)](https://modelcontextprotocol.io) workspace bridge paired with **Gemini Fan Studio** — a clean local web dashboard that lets **Gemini web** (or any MCP-compatible client) inspect, search, patch, and optionally run commands directly inside your approved local project folders.

Designed to pair seamlessly with **Antigravity**, Gemini Fan lets you offload heavy codebase exploration, planning, and cross-review to Gemini web's separate quota pool — cutting Antigravity token usage by **~65–80%** while keeping code quality high.

---

## Key Features

- **Clean modular architecture (`src/gemini_fan/`)**:
  - `settings.py` — immutable configuration loaded from `gemini_fan.json` and `GEMINI_FAN_*` environment variables.
  - `policy.py` — `WorkspaceSandbox` & `ShellPolicy` for multi-layer path, symlink, secret, and shell protection.
  - `journal.py` — thread-safe JSONL `ActivityJournal` (`logs/activity.jsonl`).
  - `workspace.py` — six guarded MCP tools with structured, concise outputs and automatic snapshot rotation.
  - `mcp_entry.py` — Streamable-HTTP MCP server (`mcp>=2,<3`).
  - `dashboard.py` + `ui/dashboard.html` — **Gemini Fan Studio** (`http://127.0.0.1:8766`).
- **Gemini Fan Studio & Web IDE (1-Click Local Web Manager)**:
  - Start, stop, and restart the MCP bridge, Web IDE, and Cloudflare Quick Tunnel (`--protocol http2`, auto-starting MCP if stopped) from your browser.
  - Automatically captures `https://<random>.trycloudflare.com/mcp`, whitelists the tunnel hostname for DNS-rebinding protection, and provides 1-click copy.
  - Built-in **4-Step Gemini Fan Handoff bar** in the Web IDE chat (`1. Plan (Gemini)` → `2. Code (AG)` → `3. Review (Gemini)` → `4. Fix (AG)`) that sends clean `@Gemini_Fan` MCP prompts directly to Gemini web.
  - Manage approved `Workspaces` (with native Windows folder picker), toggle 1-click **Read & Markdown-Only (`.md`)** vs **Full Write** mode, toggle `exec_shell`, configure `shell_allowlist`, detect port conflicts before launch, and monitor live **Activity Journal** & **Console** tabs.
- **Zero-overlap Antigravity workflow**:
  - Use a shared `HANDOFF.md` file so Gemini web handles repo exploration, planning, and cross-review while Antigravity executes focused edits and tests on a clean context.
  - If Antigravity hits its quota limit mid-task, Gemini web can take over on the exact same local files with zero migration.

---

## MCP Tools

| Tool | Type | Description |
| :--- | :--- | :--- |
| `inspect_directory` | Read-only | Renders a Unicode directory tree with file sizes; redacts secret files and skips symlinks escaping approved workspaces. |
| `view_file` | Read-only | Reads UTF-8 text files by 1-based line range (`L0001: ...`); blocks binary and secret files; capped at 400 lines / 32 KiB. |
| `find_in_files` | Read-only | Streaming literal substring search (supports `case_sensitive`); skips binary files, secrets, and excluded folders. |
| `write_file` | Write | Creates a new UTF-8 text file (or replaces an existing one with `overwrite=True`) atomically; snapshots existing files before overwriting and enforces sandbox & secret rules. |
| `apply_patches` | Write | Applies a JSON array of unique replacements (`[{"file", "find", "replace"}]`) atomically; creates pre-edit snapshots in `.gemini_fan_snapshots/<UTC>/` (auto-rotated to keep the latest 20) + a non-destructive `git stash create` ref; returns a structured JSON report. |
| `exec_shell` | Write *(OFF by default)* | Runs one serialized shell command inside an approved workspace with secret host env vars scrubbed, optional `shell_allowlist`, and full cross-platform process-tree termination on timeout (Windows & POSIX). |

---

## Quick Start

### Requirements
- **Python 3.10+**
- `cloudflared` on `PATH` *(only required when exposing the MCP endpoint to Gemini web via tunnel)*

### Windows
```powershell
py -m venv venv2
venv2\Scripts\pip install -r requirements.txt

# Double-click start_gemini_fan.bat, or run:
venv2\Scripts\python.exe gemini_fan.py ui
```

### Linux / macOS
```bash
python3 -m venv venv2
venv2/bin/pip install -r requirements.txt
venv2/bin/python gemini_fan.py ui
```

### CLI Commands
```bash
python gemini_fan.py ui      # Launch Gemini Fan Studio at http://127.0.0.1:8766
python gemini_fan.py serve   # Run the Streamable-HTTP MCP server at http://127.0.0.1:8765/mcp
python gemini_fan.py test    # Run the built-in unit & security test suite
```

---

## Pairing Gemini Fan with Antigravity (Token-Saving Workflow)

Copy [HANDOFF.example.md](HANDOFF.example.md) to `HANDOFF.md` in your project root and keep Studio in **Read & Markdown-Only (`.md`)** mode. Gemini web does all heavy repo exploration and writes exact coordinates to `HANDOFF.md`; Antigravity opens only those line ranges on a fresh chat, applies edits in parallel, and runs tests — cutting Antigravity quota usage by **~70–80%**.

1. **Gemini web** *(explore codebase & write exact coordinates to `HANDOFF.md`)*:
   ```text
   @Gemini_Fan survey <WORKSPACE_PATH> for: [TASK].
   Write a detailed English plan to <WORKSPACE_PATH>\HANDOFF.md via write_file (overwrite=True) with:
   1) Goal
   2) Exact files + line ranges + function/symbol names
   3) Exact code changes & edge cases (enough so the coder does NOT need to re-search the repo)
   4) Exact fast verify command (single-shot typecheck or targeted test only; do NOT include slow full builds like `npm run build` or watch-mode commands unless explicitly requested)
   ```
2. **Antigravity** *(open a fresh chat or run `/compact` first)*:
   ```text
   Read HANDOFF.md, open only the listed files and line ranges (do not re-scan the repo), apply the edits in parallel, run only the fast single-shot verify/typecheck command in section 4 (skip slow full builds like `npm run build` and never run watch mode), and report the results.
   ```
3. **Gemini web** *(optional independent cross-review)*:
   ```text
   @Gemini_Fan read <WORKSPACE_PATH>\HANDOFF.md and review the edited files for bugs/edge cases. Append your review notes to section 5 of HANDOFF.md.
   ```
4. **Antigravity** *(only if section 5 flags issues)*:
   ```text
   Address section 5 in HANDOFF.md and re-run only the fast single-shot verify/typecheck command in section 4 (skip `npm run build` and watch mode).
   ```
   *(Tip: if you prefer chatting in another language such as Vietnamese, append `Reply to me in Vietnamese.` to Steps 1–3 while keeping `HANDOFF.md` in English.)*

---

## Security Model

- **Strict canonical sandboxing**: every path is resolved canonically before validation; symlinks pointing outside approved workspaces or aliasing secret files are blocked.
- **Sensitive file & folder protection**: blocks `.env`, `.env.*`, `*.pem`, `*.key`, `*.p12`, `*.pfx`, `*.jks`, `*.keystore`, `id_rsa*`, `id_ed25519*`, `.npmrc`, `.netrc`, `.pypirc`, `.htpasswd`, `.ssh/`, `.aws/`, `.gnupg/`, `*secret*`, and `*credentials*`.
- **Write Policy (`md_only` / `full` / `read_only`)**: toggle **Read & Markdown-Only (`.md`)** in Studio (or set `GEMINI_FAN_WRITE_MODE=md_only`) so Gemini web can inspect the repo and write/update `.md` handoff plans (`HANDOFF.md`) while hard-blocking edits to source code files and `exec_shell`.
- **Protected internals**: `write_file` and `apply_patches` refuse writes inside `.git/` and `.gemini_fan_snapshots/`, reject binary files, and automatically rotate `.gemini_fan_snapshots/` to keep the 20 most recent backups per workspace.
- **Hardened shell execution**: `exec_shell` is **disabled by default**, scrubs secret-like host environment variables (`*KEY*`, `*SECRET*`, `*TOKEN*`, `*PASSWORD*`, `AWS_*`, etc.), supports prefix allowlisting (`GEMINI_FAN_SHELL_ALLOWLIST`), and kills the full process tree on timeout.
- **Local-only Studio**: `Gemini Fan Studio` binds strictly to `127.0.0.1:8766` with `Host` and `Origin` validation to defend against CSRF and DNS rebinding — never expose port `8766` to a public tunnel.

---

## Project Structure

```
├── gemini_fan.py              # Unified CLI (ui / serve / test)
├── pyproject.toml             # Python package metadata
├── requirements.txt           # mcp>=2,<3
├── start_gemini_fan.bat       # One-click Windows launcher
├── start_gemini_fan.ps1       # PowerShell launcher
├── HANDOFF.example.md         # Shared Gemini Fan <-> Antigravity handoff template
├── .env.example               # Environment variables reference
├── src/gemini_fan/
│   ├── settings.py            # Configuration & resource limits
│   ├── policy.py              # WorkspaceSandbox & ShellPolicy
│   ├── journal.py             # Thread-safe JSONL activity journal
│   ├── workspace.py           # Six guarded MCP tools & snapshot rotation
│   ├── mcp_entry.py           # Streamable-HTTP MCP server
│   ├── dashboard.py           # Gemini Fan Studio backend
│   └── ui/
│       ├── dashboard.html     # Gemini Fan Studio web UI
│       └── logo.png           # Gemini Fan app logo
├── demo_workspace/            # Sample project for testing
└── tests/test_gemini_fan.py   # Unit & security test suite
```

---

## License

MIT License — see [LICENSE](LICENSE) for details.
