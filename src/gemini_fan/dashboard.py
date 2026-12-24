"""Gemini Fan Studio — Local web dashboard for managing the MCP bridge & tunnel."""

from __future__ import annotations

import atexit
import collections
import contextlib
import json
import os
import re
import shutil
import socket
import subprocess
import sys
import threading
import time
import urllib.request
import webbrowser
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

import anyio
import uvicorn
from starlette.applications import Starlette
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request
from starlette.responses import HTMLResponse, JSONResponse, Response
from starlette.routing import Route

from .journal import ActivityJournal
from .settings import DEFAULT_CONFIG_PATH, DEFAULT_JOURNAL_PATH, DEFAULT_WORKSPACE, PKG_ROOT, REPO_ROOT

UI_HTML = PKG_ROOT / "ui" / "dashboard.html"
UI_IDE_HTML = PKG_ROOT / "ui" / "ide.html"
UI_LOGO = PKG_ROOT / "ui" / "logo.png"
IDE_SERVER_DIR = REPO_ROOT / "ide" / "server"
IDE_UI_PORT = int(os.environ.get("GEMINI_FAN_IDE_PORT", "3000"))
IDE_EXT_PORT = int(os.environ.get("GEMINI_FAN_IDE_EXT_PORT", "3456"))
CLI_ENTRY = REPO_ROOT / "gemini_fan.py"

STUDIO_HOST = os.environ.get("GEMINI_FAN_STUDIO_HOST", "127.0.0.1").strip() or "127.0.0.1"
STUDIO_PORT = int(os.environ.get("GEMINI_FAN_STUDIO_PORT", "8766"))

_TUNNEL_RE = re.compile(r"https://[a-zA-Z0-9-]+\.trycloudflare\.com")
_RING_CAP = 300


def _is_port_in_use(host: str, port: int) -> bool:
    probe_host = "127.0.0.1" if host in {"0.0.0.0", "::", ""} else host
    try:
        with socket.create_connection((probe_host, port), timeout=0.35):
            return True
    except OSError:
        return False


def _default_cfg() -> dict[str, Any]:
    return {
        "workspaces": [str(DEFAULT_WORKSPACE)],
        "public_hosts": [],
        "bind_host": "127.0.0.1",
        "bind_port": 8765,
        "write_mode": "md_only",
        "read_only": False,
        "allow_shell": False,
        "shell_allowlist": [],
    }


def _normalize_write_mode(raw: Any, read_only_flag: bool = False) -> str:
    val = str(raw or "").strip().lower()
    if val in {"full", "md_only", "read_only"}:
        return val
    return "read_only" if read_only_flag else "full"


def read_cfg() -> dict[str, Any]:
    cfg = _default_cfg()
    if DEFAULT_CONFIG_PATH.is_file():
        try:
            loaded = json.loads(DEFAULT_CONFIG_PATH.read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                cfg.update(loaded)
        except (OSError, json.JSONDecodeError):
            pass
    cfg["workspaces"] = [str(p).strip() for p in cfg.get("workspaces", []) if str(p).strip()] or [
        str(DEFAULT_WORKSPACE)
    ]
    cfg["public_hosts"] = [str(h).strip() for h in cfg.get("public_hosts", []) if str(h).strip()]
    cfg["shell_allowlist"] = [str(c).strip() for c in cfg.get("shell_allowlist", []) if str(c).strip()]
    cfg["bind_host"] = str(cfg.get("bind_host") or "127.0.0.1").strip() or "127.0.0.1"
    try:
        cfg["bind_port"] = min(max(int(cfg.get("bind_port", 8765)), 1), 65535)
    except (TypeError, ValueError):
        cfg["bind_port"] = 8765
    mode = _normalize_write_mode(cfg.get("write_mode"), bool(cfg.get("read_only", False)))
    cfg["write_mode"] = mode
    cfg["read_only"] = mode == "read_only"
    cfg["allow_shell"] = bool(cfg.get("allow_shell", False))
    return cfg


def write_cfg(data: dict[str, Any]) -> dict[str, Any]:
    mode = _normalize_write_mode(data.get("write_mode"), bool(data.get("read_only", False)))
    clean = {
        "workspaces": list(dict.fromkeys(str(p).strip() for p in data.get("workspaces", []) if str(p).strip()))
        or [str(DEFAULT_WORKSPACE)],
        "public_hosts": list(
            dict.fromkeys(str(h).strip() for h in data.get("public_hosts", []) if str(h).strip())
        ),
        "bind_host": str(data.get("bind_host") or "127.0.0.1").strip() or "127.0.0.1",
        "bind_port": min(max(int(data.get("bind_port", 8765)), 1), 65535),
        "write_mode": mode,
        "read_only": mode == "read_only",
        "allow_shell": bool(data.get("allow_shell", False)),
        "shell_allowlist": list(
            dict.fromkeys(str(c).strip() for c in data.get("shell_allowlist", []) if str(c).strip())
        ),
    }
    DEFAULT_CONFIG_PATH.write_text(json.dumps(clean, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    return clean


class SubprocessSlot:
    """Manages one child process with a thread-safe console ring buffer."""

    def __init__(self, label: str) -> None:
        self.label = label
        self._lock = threading.Lock()
        self._proc: subprocess.Popen[str] | None = None
        self._started: float | None = None
        self._lines: collections.deque[str] = collections.deque(maxlen=_RING_CAP)
        self._hook: Any = None

    def on_output(self, fn: Any) -> None:
        self._hook = fn

    def running(self) -> bool:
        with self._lock:
            return self._proc is not None and self._proc.poll() is None

    def info(self) -> dict[str, Any]:
        with self._lock:
            alive = self._proc is not None and self._proc.poll() is None
            return {
                "running": alive,
                "pid": self._proc.pid if alive and self._proc else None,
                "uptime_s": round(time.time() - self._started, 1) if alive and self._started else 0.0,
            }

    def tail(self) -> list[str]:
        with self._lock:
            return list(self._lines)

    def push_line(self, line: str) -> None:
        with self._lock:
            self._lines.append(line)

    def launch(self, argv: list[str], env: dict[str, str] | None = None, cwd: Path | None = None) -> None:
        with self._lock:
            if self._proc is not None and self._proc.poll() is None:
                return
            self._lines.clear()
            kwargs: dict[str, Any] = {
                "stdout": subprocess.PIPE,
                "stderr": subprocess.STDOUT,
                "text": True,
                "encoding": "utf-8",
                "errors": "replace",
                "bufsize": 1,
                "cwd": str(cwd or REPO_ROOT),
                "env": env,
            }
            if os.name == "nt":
                kwargs["creationflags"] = subprocess.CREATE_NEW_PROCESS_GROUP
            self._proc = subprocess.Popen(argv, **kwargs)
            self._started = time.time()
            proc = self._proc

        threading.Thread(target=self._pump, args=(proc,), daemon=True).start()

    def _pump(self, proc: subprocess.Popen[str]) -> None:
        if proc.stdout is None:
            return
        try:
            for raw in proc.stdout:
                line = raw.rstrip("\r\n")
                self.push_line(line)
                if self._hook:
                    try:
                        self._hook(line)
                    except Exception:
                        pass
        except OSError:
            pass

    def terminate(self) -> None:
        with self._lock:
            proc = self._proc
            self._proc = None
            self._started = None
        if proc is None or proc.poll() is not None:
            return
        if os.name == "nt":
            try:
                subprocess.run(
                    ["taskkill", "/F", "/T", "/PID", str(proc.pid)],
                    capture_output=True,
                    timeout=8,
                    check=False,
                )
            except (subprocess.SubprocessError, OSError):
                proc.kill()
        else:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()


class StudioRuntime:
    """Coordinates the MCP server, optional cloudflared tunnel, and optional agy CLI."""

    def __init__(self) -> None:
        self.mcp = SubprocessSlot("mcp")
        self.tunnel = SubprocessSlot("tunnel")
        self.agy = SubprocessSlot("agy")
        self.ide = SubprocessSlot("ide")
        self.journal = ActivityJournal(DEFAULT_JOURNAL_PATH)
        self._lock = threading.Lock()
        self._tunnel_url: str | None = None
        self._tunnel_host: str | None = None
        self.tunnel.on_output(self._watch_tunnel_output)

    def _watch_tunnel_output(self, line: str) -> None:
        match = _TUNNEL_RE.search(line)
        if not match:
            return
        url = match.group(0)
        host = urlparse(url).hostname
        should_restart = False
        with self._lock:
            if self._tunnel_url != url:
                self._tunnel_url = url
                self._tunnel_host = host
                should_restart = self.mcp.running()
        if should_restart:
            self.mcp.push_line(f"[Studio] Tunnel ready ({host}) — reloading MCP server to allow host...")
            self.restart_mcp()

    def _mcp_env(self, cfg: dict[str, Any]) -> dict[str, str]:
        env = dict(os.environ)
        env["GEMINI_FAN_WORKSPACES"] = ",".join(cfg["workspaces"])
        hosts = list(cfg["public_hosts"])
        with self._lock:
            if self._tunnel_host and self._tunnel_host not in hosts:
                hosts.append(self._tunnel_host)
        env["GEMINI_FAN_PUBLIC_HOSTS"] = ",".join(hosts)
        env["GEMINI_FAN_HOST"] = cfg["bind_host"]
        env["GEMINI_FAN_PORT"] = str(cfg["bind_port"])
        env["GEMINI_FAN_WRITE_MODE"] = cfg["write_mode"]
        env["GEMINI_FAN_READ_ONLY"] = "1" if cfg["write_mode"] == "read_only" else "0"
        env["GEMINI_FAN_ALLOW_SHELL"] = "1" if cfg["allow_shell"] else "0"
        env["GEMINI_FAN_SHELL_ALLOWLIST"] = ",".join(cfg["shell_allowlist"])
        return env

    def start_mcp(self) -> None:
        cfg = read_cfg()
        if not self.mcp.running() and _is_port_in_use(cfg["bind_host"], cfg["bind_port"]):
            raise RuntimeError(
                f"Cổng {cfg['bind_host']}:{cfg['bind_port']} đang bị tiến trình khác chiếm dụng. "
                "Hãy đóng tiến trình cũ hoặc đổi Port trước khi khởi chạy."
            )
        self.mcp.launch([sys.executable, str(CLI_ENTRY), "serve"], env=self._mcp_env(cfg))

    def stop_mcp(self) -> None:
        self.mcp.terminate()

    def restart_mcp(self) -> None:
        cfg = read_cfg()
        self.mcp.terminate()
        deadline = time.time() + 4.0
        while time.time() < deadline and _is_port_in_use(cfg["bind_host"], cfg["bind_port"]):
            time.sleep(0.15)
        self.start_mcp()

    def start_tunnel(self) -> None:
        exe = shutil.which("cloudflared")
        if not exe:
            raise RuntimeError("Không tìm thấy `cloudflared` trong PATH.")
        cfg = read_cfg()
        if not self.mcp.running() and not _is_port_in_use(cfg["bind_host"], cfg["bind_port"]):
            self.start_mcp()
        with self._lock:
            self._tunnel_url = None
            self._tunnel_host = None
        self.tunnel.launch(
            [exe, "tunnel", "--protocol", "http2", "--url", f"http://{cfg['bind_host']}:{cfg['bind_port']}"]
        )

    def stop_tunnel(self) -> None:
        self.tunnel.terminate()
        with self._lock:
            self._tunnel_url = None
            self._tunnel_host = None

    def find_agy_cli(self) -> str | None:
        return shutil.which("agy") or shutil.which("antigravity")

    def run_agy(self, workspace: str, prompt: str) -> None:
        exe = self.find_agy_cli()
        if not exe:
            raise RuntimeError("Không tìm thấy Antigravity CLI (`agy`) trong PATH. Hãy dùng nút Copy Prompt Bước 2 để dán vào Antigravity IDE.")
        ws = _resolve_approved_workspace(workspace)
        self.agy.launch([exe, prompt], env=dict(os.environ), cwd=ws)
        self.agy.push_line(f"[Studio] Workspace: {ws}")

    def stop_agy(self) -> None:
        self.agy.terminate()

    def ide_available(self) -> bool:
        return (IDE_SERVER_DIR / "server.js").is_file()

    def start_ide(self) -> None:
        if not self.ide_available():
            raise RuntimeError("Không tìm thấy ide/server/server.js trong Gemini Fan.")
        node = shutil.which("node")
        if not node:
            raise RuntimeError("Không tìm thấy Node.js (`node`) trong PATH.")
        if _is_port_in_use("127.0.0.1", IDE_UI_PORT):
            return
        env = dict(os.environ)
        env["UI_PORT"] = str(IDE_UI_PORT)
        env["EXT_PORT"] = str(IDE_EXT_PORT)
        self.ide.launch([node, "server.js"], env=env, cwd=IDE_SERVER_DIR)

    def stop_ide(self) -> None:
        self.ide.terminate()

    def restart_ide(self) -> None:
        self.ide.terminate()
        deadline = time.time() + 4.0
        while time.time() < deadline and _is_port_in_use("127.0.0.1", IDE_UI_PORT):
            time.sleep(0.15)
        self.start_ide()

    def state(self) -> dict[str, Any]:
        cfg = read_cfg()
        m_info = self.mcp.info()
        m_info["port_conflict"] = (not m_info["running"]) and _is_port_in_use(
            cfg["bind_host"], cfg["bind_port"]
        )
        t_info = self.tunnel.info()
        ide_info = self.ide.info()
        ide_reachable = ide_info["running"] or _is_port_in_use("127.0.0.1", IDE_UI_PORT)
        agy_exe = self.find_agy_cli()
        with self._lock:
            t_url = self._tunnel_url if t_info["running"] else None
        return {
            "mcp": m_info,
            "tunnel": {
                **t_info,
                "url": t_url,
                "mcp_url": f"{t_url}/mcp" if t_url else None,
                "cloudflared_installed": shutil.which("cloudflared") is not None,
            },
            "ide": {
                **ide_info,
                "available": self.ide_available(),
                "node_installed": shutil.which("node") is not None,
                "reachable": ide_reachable,
                "url": f"http://127.0.0.1:{IDE_UI_PORT}",
                "ext_port": IDE_EXT_PORT,
            },
            "agy": {
                **self.agy.info(),
                "installed": agy_exe is not None,
                "exe": agy_exe,
            },
            "local_url": f"http://{cfg['bind_host']}:{cfg['bind_port']}/mcp",
            "config": cfg,
            "workspace_checks": [{"path": p, "exists": Path(p).is_dir()} for p in cfg["workspaces"]],
        }

    def close(self) -> None:
        self.ide.terminate()
        self.agy.terminate()
        self.tunnel.terminate()
        self.mcp.terminate()


runtime = StudioRuntime()
atexit.register(runtime.close)


class LocalhostGuardMiddleware(BaseHTTPMiddleware):
    """Blocks cross-origin mutations and non-localhost Host headers."""

    def __init__(self, app: Any, port: int) -> None:
        super().__init__(app)
        self._hosts = {f"127.0.0.1:{port}", f"localhost:{port}", "127.0.0.1", "localhost"}

    async def dispatch(self, request: Request, call_next: Any) -> Response:
        host = (request.headers.get("host") or "").lower()
        if host and host not in self._hosts:
            return JSONResponse({"error": "Forbidden host"}, status_code=403)
        if request.method in {"POST", "PUT", "DELETE", "PATCH"}:
            origin = (request.headers.get("origin") or "").lower()
            if origin and urlparse(origin).hostname not in {"127.0.0.1", "localhost"}:
                return JSONResponse({"error": "Forbidden origin"}, status_code=403)
        return await call_next(request)


def _probe_mcp(url: str) -> dict[str, Any]:
    headers = {"Content-Type": "application/json", "Accept": "application/json, text/event-stream"}

    def _rpc(payload: dict[str, Any], sid: str | None = None) -> tuple[dict[str, Any], str | None]:
        h = dict(headers)
        if sid:
            h["Mcp-Session-Id"] = sid
        req = urllib.request.Request(url, data=json.dumps(payload).encode("utf-8"), headers=h, method="POST")
        with urllib.request.urlopen(req, timeout=8) as resp:
            new_sid = resp.headers.get("Mcp-Session-Id") or sid
            text = resp.read().decode("utf-8").strip()
        for line in text.splitlines():
            if line.strip().startswith("data:"):
                return json.loads(line.strip()[5:].strip()), new_sid
        return json.loads(text), new_sid

    t0 = time.perf_counter()
    init_res, sid = _rpc(
        {
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {
                "protocolVersion": "2024-11-05",
                "capabilities": {},
                "clientInfo": {"name": "gemini-fan-studio", "version": "2.0.0"},
            },
        }
    )
    list_res, _ = _rpc({"jsonrpc": "2.0", "id": 2, "method": "tools/list"}, sid=sid)
    ms = round((time.perf_counter() - t0) * 1000, 1)
    sinfo = (init_res.get("result") or {}).get("serverInfo") or {}
    tools = [t.get("name") for t in (list_res.get("result") or {}).get("tools") or []]
    return {"ok": True, "server_name": sinfo.get("name"), "tools": tools, "latency_ms": ms}


_PICKER_LOCK = threading.Lock()


async def page_home(_req: Request) -> Response:
    return HTMLResponse(
        UI_HTML.read_text(encoding="utf-8"),
        headers={"Cache-Control": "no-store"},
    )


async def page_ide(_req: Request) -> Response:
    return HTMLResponse(
        UI_IDE_HTML.read_text(encoding="utf-8"),
        headers={"Cache-Control": "no-store"},
    )


async def ep_ide_action(req: Request) -> JSONResponse:
    act = req.path_params["action"]
    try:
        if act == "start":
            runtime.start_ide()
        elif act == "stop":
            runtime.stop_ide()
        elif act == "restart":
            runtime.restart_ide()
        else:
            return JSONResponse({"error": f"Unknown action {act}"}, status_code=400)
        return JSONResponse({"ok": True, "state": runtime.state()})
    except Exception as exc:
        return JSONResponse({"ok": False, "error": str(exc)}, status_code=400)


async def ep_logo(_req: Request) -> Response:
    return Response(
        UI_LOGO.read_bytes(),
        media_type="image/png",
        headers={"Cache-Control": "public, max-age=3600"},
    )


async def ep_state(_req: Request) -> JSONResponse:
    return JSONResponse(runtime.state())


def _resolve_approved_workspace(raw_ws: str) -> Path:
    cfg = read_cfg()
    approved = {Path(p).expanduser().resolve() for p in cfg["workspaces"]}
    target = Path((raw_ws or "").strip()).expanduser().resolve()
    if target not in approved:
        raise ValueError("Workspace chưa nằm trong danh sách được phép.")
    if not target.is_dir():
        raise ValueError(f"Thư mục không tồn tại: {target}")
    return target


async def ep_console(_req: Request) -> JSONResponse:
    return JSONResponse({
        "mcp": runtime.mcp.tail(),
        "tunnel": runtime.tunnel.tail(),
        "agy": runtime.agy.tail(),
        "ide": runtime.ide.tail(),
    })


async def ep_handoff_read(req: Request) -> JSONResponse:
    raw_ws = (req.query_params.get("workspace") or "").strip()
    if not raw_ws:
        cfg = read_cfg()
        raw_ws = cfg["workspaces"][0] if cfg["workspaces"] else ""
    try:
        ws = _resolve_approved_workspace(raw_ws)
    except ValueError as exc:
        return JSONResponse({"ok": False, "error": str(exc)}, status_code=400)

    handoff = ws / "HANDOFF.md"
    if not handoff.is_file():
        return JSONResponse({
            "ok": True,
            "workspace": str(ws),
            "path": str(handoff),
            "exists": False,
            "content": "",
            "mtime": 0.0,
            "size_bytes": 0,
            "agy": {**runtime.agy.info(), "installed": runtime.find_agy_cli() is not None},
        })
    try:
        st = handoff.stat()
        text = handoff.read_text(encoding="utf-8", errors="replace")
        if len(text) > 120_000:
            text = text[:120_000] + "\n\n... [truncated for preview]"
        return JSONResponse({
            "ok": True,
            "workspace": str(ws),
            "path": str(handoff),
            "exists": True,
            "content": text,
            "mtime": st.st_mtime,
            "size_bytes": st.st_size,
            "agy": {**runtime.agy.info(), "installed": runtime.find_agy_cli() is not None},
        })
    except OSError as exc:
        return JSONResponse({"ok": False, "error": str(exc)}, status_code=500)


async def ep_handoff_init(req: Request) -> JSONResponse:
    try:
        payload = await req.json()
        ws = _resolve_approved_workspace(str(payload.get("workspace") or ""))
        handoff = ws / "HANDOFF.md"
        if handoff.exists() and not payload.get("overwrite", False):
            return JSONResponse({"ok": True, "created": False, "path": str(handoff)})
        tpl = REPO_ROOT / "HANDOFF.example.md"
        content = tpl.read_text(encoding="utf-8") if tpl.is_file() else "# HANDOFF\n\n## 1. Goal\n- \n"
        handoff.write_text(content, encoding="utf-8")
        return JSONResponse({"ok": True, "created": True, "path": str(handoff)})
    except Exception as exc:
        return JSONResponse({"ok": False, "error": str(exc)}, status_code=400)


async def ep_handoff_open(req: Request) -> JSONResponse:
    try:
        payload = await req.json()
        ws = _resolve_approved_workspace(str(payload.get("workspace") or ""))
        if os.name == "nt":
            os.startfile(str(ws))  # type: ignore[attr-defined]
        else:
            subprocess.Popen(["xdg-open", str(ws)])
        return JSONResponse({"ok": True, "path": str(ws)})
    except Exception as exc:
        return JSONResponse({"ok": False, "error": str(exc)}, status_code=400)


async def ep_handoff_run_agy(req: Request) -> JSONResponse:
    try:
        payload = await req.json()
        ws = str(payload.get("workspace") or "")
        prompt = str(payload.get("prompt") or "").strip() or (
            "Read HANDOFF.md, open only the listed files and line ranges (do not re-scan the repo), "
            "apply the edits in parallel, run only the fast single-shot verify/typecheck command in section 4 "
            "(skip slow full builds like `npm run build` and never run watch mode), and report the results."
        )
        runtime.run_agy(ws, prompt)
        return JSONResponse({"ok": True, "state": runtime.state()})
    except Exception as exc:
        return JSONResponse({"ok": False, "error": str(exc)}, status_code=400)


async def ep_handoff_stop_agy(_req: Request) -> JSONResponse:
    runtime.stop_agy()
    return JSONResponse({"ok": True, "state": runtime.state()})


async def ep_mcp_action(req: Request) -> JSONResponse:
    act = req.path_params["action"]
    try:
        if act == "start":
            runtime.start_mcp()
        elif act == "stop":
            runtime.stop_mcp()
        elif act == "restart":
            runtime.restart_mcp()
        else:
            return JSONResponse({"error": f"Unknown action {act}"}, status_code=400)
        return JSONResponse({"ok": True, "state": runtime.state()})
    except Exception as exc:
        return JSONResponse({"ok": False, "error": str(exc)}, status_code=500)


async def ep_tunnel_action(req: Request) -> JSONResponse:
    act = req.path_params["action"]
    try:
        if act == "start":
            runtime.start_tunnel()
        elif act == "stop":
            runtime.stop_tunnel()
        else:
            return JSONResponse({"error": f"Unknown action {act}"}, status_code=400)
        return JSONResponse({"ok": True, "state": runtime.state()})
    except Exception as exc:
        return JSONResponse({"ok": False, "error": str(exc)}, status_code=400)


async def ep_save_config(req: Request) -> JSONResponse:
    try:
        payload = await req.json()
        if not isinstance(payload, dict):
            return JSONResponse({"error": "JSON object expected"}, status_code=400)
        restart = bool(payload.pop("restart", False))
        saved = write_cfg(payload)
        if restart and runtime.mcp.running():
            runtime.restart_mcp()
        return JSONResponse({"ok": True, "config": saved, "state": runtime.state()})
    except Exception as exc:
        return JSONResponse({"ok": False, "error": str(exc)}, status_code=400)


async def ep_pick_folder(_req: Request) -> JSONResponse:
    if os.name != "nt":
        return JSONResponse({"ok": False, "error": "Chỉ hỗ trợ hộp thoại chọn thư mục trên Windows."}, status_code=400)
    if not _PICKER_LOCK.acquire(blocking=False):
        return JSONResponse(
            {"ok": False, "error": "Hộp thoại chọn thư mục đang mở — hãy kiểm tra thanh tác vụ (Taskbar)."},
            status_code=409,
        )
    script = (
        "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); "
        "Add-Type -AssemblyName System.Windows.Forms; "
        "[System.Windows.Forms.Application]::EnableVisualStyles(); "
        "$owner = New-Object System.Windows.Forms.Form; "
        "$owner.TopMost = $true; "
        "$owner.StartPosition = 'CenterScreen'; "
        "$owner.Width = 1; $owner.Height = 1; $owner.ShowInTaskbar = $false; "
        "$owner.Opacity = 0; $owner.Show(); $owner.Activate(); "
        "$d = New-Object System.Windows.Forms.FolderBrowserDialog; "
        "$d.Description = 'Chon thu muc du an cho Gemini Fan'; "
        "$d.UseDescriptionForTitle = $true; "
        "$d.ShowNewFolderButton = $true; "
        "try { "
        "  if ($d.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $d.SelectedPath } "
        "} finally { $owner.Close(); $owner.Dispose(); $d.Dispose() }"
    )
    try:
        proc = await anyio.to_thread.run_sync(
            lambda: subprocess.run(
                ["powershell", "-NoProfile", "-STA", "-WindowStyle", "Hidden", "-Command", script],
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=120,
                check=False,
            )
        )
        return JSONResponse({"ok": True, "path": (proc.stdout or "").strip()})
    finally:
        _PICKER_LOCK.release()


async def ep_journal(req: Request) -> JSONResponse:
    limit = min(max(int(req.query_params.get("limit", "120")), 1), 500)
    return JSONResponse({"entries": runtime.journal.recent(limit)})


async def ep_clear_journal(_req: Request) -> JSONResponse:
    runtime.journal.clear()
    return JSONResponse({"ok": True})


async def ep_probe(_req: Request) -> JSONResponse:
    cfg = read_cfg()
    try:
        result = await anyio.to_thread.run_sync(
            _probe_mcp, f"http://{cfg['bind_host']}:{cfg['bind_port']}/mcp"
        )
        return JSONResponse(result)
    except Exception as exc:
        return JSONResponse({"ok": False, "error": str(exc)}, status_code=502)


@contextlib.asynccontextmanager
async def _lifespan(_app: Starlette):
    yield
    runtime.close()


def create_studio_app(port: int = STUDIO_PORT) -> Starlette:
    studio = Starlette(
        routes=[
            Route("/", page_home),
            Route("/ide", page_ide),
            Route("/logo.png", ep_logo),
            Route("/favicon.ico", ep_logo),
            Route("/api/state", ep_state),
            Route("/api/console", ep_console),
            Route("/api/ide/{action:str}", ep_ide_action, methods=["POST"]),
            Route("/api/handoff", ep_handoff_read, methods=["GET"]),
            Route("/api/handoff/init", ep_handoff_init, methods=["POST"]),
            Route("/api/handoff/open", ep_handoff_open, methods=["POST"]),
            Route("/api/handoff/run-agy", ep_handoff_run_agy, methods=["POST"]),
            Route("/api/handoff/stop-agy", ep_handoff_stop_agy, methods=["POST"]),
            Route("/api/mcp/{action:str}", ep_mcp_action, methods=["POST"]),
            Route("/api/tunnel/{action:str}", ep_tunnel_action, methods=["POST"]),
            Route("/api/config", ep_save_config, methods=["POST"]),
            Route("/api/pick-folder", ep_pick_folder, methods=["POST"]),
            Route("/api/journal", ep_journal, methods=["GET"]),
            Route("/api/journal", ep_clear_journal, methods=["DELETE"]),
            Route("/api/probe", ep_probe, methods=["POST"]),
        ],
        lifespan=_lifespan,
    )
    studio.add_middleware(LocalhostGuardMiddleware, port=port)
    return studio


def run_studio(host: str = STUDIO_HOST, port: int = STUDIO_PORT, open_browser: bool = True) -> None:
    if not DEFAULT_CONFIG_PATH.is_file():
        write_cfg(_default_cfg())
    url = f"http://{host}:{port}"
    print(f"Gemini Fan Studio running at {url}")
    if open_browser and os.environ.get("GEMINI_FAN_NO_BROWSER") != "1":
        threading.Timer(0.9, lambda: webbrowser.open(url)).start()
    uvicorn.run(create_studio_app(port=port), host=host, port=port, log_level="warning")
