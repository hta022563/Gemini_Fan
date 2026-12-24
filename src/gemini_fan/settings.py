"""Configuration and resource limit definitions for Gemini Fan."""

from __future__ import annotations

import json
import os
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

PKG_ROOT = Path(__file__).resolve().parent
REPO_ROOT = PKG_ROOT.parents[1]
DEFAULT_WORKSPACE = (REPO_ROOT / "demo_workspace").resolve()
DEFAULT_CONFIG_PATH = REPO_ROOT / "gemini_fan.json"
DEFAULT_JOURNAL_PATH = REPO_ROOT / "logs" / "activity.jsonl"

SNAPSHOT_FOLDER = ".gemini_fan_snapshots"

EXCLUDED_FOLDERS: frozenset[str] = frozenset(
    {
        ".git",
        "node_modules",
        ".venv",
        "venv",
        "venv2",
        "__pycache__",
        ".pytest_cache",
        ".mypy_cache",
        SNAPSHOT_FOLDER,
    }
)


@dataclass(frozen=True)
class ResourceLimits:
    max_tree_depth: int = 8
    max_tree_nodes: int = 500
    max_view_lines: int = 400
    max_view_bytes: int = 32 * 1024
    max_search_hits: int = 500
    max_search_query_chars: int = 4096
    max_search_file_bytes: int = 2 * 1024 * 1024
    max_search_output_bytes: int = 32 * 1024
    max_snippet_chars: int = 200
    max_patch_payload_bytes: int = 2 * 1024 * 1024
    max_patches_per_call: int = 50
    max_write_file_bytes: int = 2 * 1024 * 1024
    max_snapshots_per_workspace: int = 20
    max_shell_output_bytes: int = 16 * 1024
    min_shell_timeout: int = 1
    max_shell_timeout: int = 300
    binary_probe_bytes: int = 8192


LIMITS = ResourceLimits()


VALID_WRITE_MODES: frozenset[str] = frozenset({"full", "md_only", "read_only"})


def _as_write_mode(value: str | None, fallback: str) -> str:
    if value is None or not value.strip():
        return fallback
    norm = value.strip().lower()
    return norm if norm in VALID_WRITE_MODES else fallback


def _split_csv(value: str | None) -> list[str]:
    if not value:
        return []
    return [part.strip() for part in value.split(",") if part.strip()]


def _as_bool(value: str | None, fallback: bool) -> bool:
    if value is None or not value.strip():
        return fallback
    return value.strip().lower() in {"1", "true", "yes", "on"}


def _as_port(value: str | None, fallback: int) -> int:
    if value is None or not value.strip():
        return fallback
    try:
        parsed = int(value.strip())
    except ValueError:
        return fallback
    return min(max(parsed, 1), 65535)


def _read_json_file(path: Path) -> dict[str, Any]:
    if not path.is_file():
        return {}
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
        return raw if isinstance(raw, dict) else {}
    except (OSError, json.JSONDecodeError):
        return {}


@dataclass(frozen=True)
class FanSettings:
    """Immutable runtime settings for the Gemini Fan MCP server."""

    workspaces: tuple[Path, ...]
    public_hosts: tuple[str, ...] = field(default_factory=tuple)
    bind_host: str = "127.0.0.1"
    bind_port: int = 8765
    endpoint_path: str = "/mcp"
    journal_path: Path = DEFAULT_JOURNAL_PATH
    write_mode: str = "full"
    read_only: bool = False
    allow_shell: bool = False
    shell_allowlist: tuple[str, ...] = field(default_factory=tuple)

    @classmethod
    def load(cls, config_path: Path | None = None) -> "FanSettings":
        cfg_file = config_path or Path(
            os.environ.get("GEMINI_FAN_CONFIG", str(DEFAULT_CONFIG_PATH))
        )
        stored = _read_json_file(cfg_file)

        env_ws = _split_csv(os.environ.get("GEMINI_FAN_WORKSPACES"))
        if env_ws:
            raw_ws = env_ws
        elif isinstance(stored.get("workspaces"), list) and stored["workspaces"]:
            raw_ws = [str(item).strip() for item in stored["workspaces"] if str(item).strip()]
        else:
            raw_ws = []

        resolved_ws = (
            tuple(dict.fromkeys(Path(p).expanduser().resolve() for p in raw_ws))
            if raw_ws
            else (DEFAULT_WORKSPACE,)
        )

        env_hosts = _split_csv(os.environ.get("GEMINI_FAN_PUBLIC_HOSTS"))
        stored_hosts = (
            [str(h).strip() for h in stored.get("public_hosts", []) if str(h).strip()]
            if isinstance(stored.get("public_hosts"), list)
            else []
        )
        merged_hosts = tuple(dict.fromkeys(env_hosts + stored_hosts))

        bind_host = (
            os.environ.get("GEMINI_FAN_HOST", "").strip()
            or str(stored.get("bind_host") or "127.0.0.1").strip()
            or "127.0.0.1"
        )
        stored_port = stored["bind_port"] if isinstance(stored.get("bind_port"), int) else 8765
        bind_port = _as_port(os.environ.get("GEMINI_FAN_PORT"), stored_port)

        stored_ro = bool(stored.get("read_only", False))
        read_only = _as_bool(os.environ.get("GEMINI_FAN_READ_ONLY"), stored_ro)
        stored_mode = _as_write_mode(
            str(stored.get("write_mode") or ""),
            "read_only" if stored_ro else "full",
        )
        write_mode = _as_write_mode(os.environ.get("GEMINI_FAN_WRITE_MODE"), stored_mode)
        if read_only:
            write_mode = "read_only"
        read_only = write_mode == "read_only"

        stored_shell = bool(stored.get("allow_shell", False))
        allow_shell = _as_bool(os.environ.get("GEMINI_FAN_ALLOW_SHELL"), stored_shell)

        env_allow = _split_csv(os.environ.get("GEMINI_FAN_SHELL_ALLOWLIST"))
        if env_allow:
            shell_allow = tuple(env_allow)
        elif isinstance(stored.get("shell_allowlist"), list):
            shell_allow = tuple(
                str(x).strip() for x in stored["shell_allowlist"] if str(x).strip()
            )
        else:
            shell_allow = ()

        journal_env = os.environ.get("GEMINI_FAN_JOURNAL", "").strip()
        journal_path = Path(journal_env).expanduser().resolve() if journal_env else DEFAULT_JOURNAL_PATH

        return cls(
            workspaces=resolved_ws,
            public_hosts=merged_hosts,
            bind_host=bind_host,
            bind_port=bind_port,
            journal_path=journal_path,
            write_mode=write_mode,
            read_only=read_only,
            allow_shell=allow_shell,
            shell_allowlist=shell_allow,
        )

    def to_dict(self) -> dict[str, Any]:
        return {
            "workspaces": [str(p) for p in self.workspaces],
            "public_hosts": list(self.public_hosts),
            "bind_host": self.bind_host,
            "bind_port": self.bind_port,
            "write_mode": self.write_mode,
            "read_only": self.read_only,
            "allow_shell": self.allow_shell,
            "shell_allowlist": list(self.shell_allowlist),
        }
