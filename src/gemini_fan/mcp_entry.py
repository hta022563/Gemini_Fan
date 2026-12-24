"""Streamable-HTTP MCP server wiring for Gemini Fan."""

from __future__ import annotations

import logging

from mcp.server.mcpserver import MCPServer
from mcp.server.mcpserver.exceptions import ToolError
from mcp.server.transport_security import TransportSecuritySettings
from mcp_types import ToolAnnotations

from .journal import ActivityJournal
from .policy import ShellPolicy, WorkspaceSandbox
from .settings import FanSettings
from .workspace import WorkspaceService


def build_mcp_server(settings: FanSettings | None = None) -> tuple[MCPServer, FanSettings]:
    cfg = settings or FanSettings.load()
    sandbox = WorkspaceSandbox(cfg.workspaces)
    shell_policy = ShellPolicy(allow_shell=cfg.allow_shell, allowlist=cfg.shell_allowlist)
    journal = ActivityJournal(cfg.journal_path)
    service = WorkspaceService(
        sandbox=sandbox,
        shell_policy=shell_policy,
        journal=journal,
        write_mode=cfg.write_mode,
    )

    mode_note = ""
    if cfg.write_mode == "read_only":
        mode_note = " Read-Only Mode is currently ACTIVE (write_file, apply_patches, exec_shell blocked)."
    elif cfg.write_mode == "md_only":
        mode_note = " Markdown-Only (.md) Mode is currently ACTIVE (only .md files can be written or patched; code files and exec_shell are blocked)."

    server = MCPServer(
        "Gemini Fan",
        instructions=(
            "Gemini Fan local workspace bridge. Available tools: inspect_directory, "
            "view_file, find_in_files, write_file, apply_patches (with automatic snapshots), "
            "and exec_shell (when enabled). All operations are confined to approved "
            "workspaces; secret files and .git internals are protected." + mode_note
        ),
    )

    def _safe_call(fn, *args):
        try:
            return fn(*args)
        except (ValueError, FileNotFoundError, PermissionError) as exc:
            raise ToolError(str(exc)) from exc

    @server.tool(
        annotations=ToolAnnotations(read_only_hint=True, destructive_hint=False),
        title="Inspect directory",
        description="Render a Unicode directory tree with file sizes under an approved workspace.",
    )
    def inspect_directory(directory: str, depth: int = 3) -> str:
        return _safe_call(service.inspect_directory, directory, depth)

    @server.tool(
        annotations=ToolAnnotations(read_only_hint=True, destructive_hint=False),
        title="View file",
        description="Read a UTF-8 text file by 1-based line range [from_line, to_line]. Blocks binary and secret files.",
    )
    def view_file(file_path: str, from_line: int = 1, to_line: int = 200) -> str:
        return _safe_call(service.view_file, file_path, from_line, to_line)

    @server.tool(
        annotations=ToolAnnotations(read_only_hint=True, destructive_hint=False),
        title="Find in files",
        description="Literal substring search across text files in an approved workspace. Supports case_sensitive toggle.",
    )
    def find_in_files(
        query: str,
        directory: str,
        limit: int = 50,
        case_sensitive: bool = True,
    ) -> str:
        return _safe_call(service.find_in_files, query, directory, limit, case_sensitive)

    @server.tool(
        annotations=ToolAnnotations(read_only_hint=False, destructive_hint=True),
        title="Write file",
        description=(
            "Create a new UTF-8 text file (or replace an existing one with overwrite=True) "
            "inside an approved workspace. Creates a pre-edit snapshot when overwriting."
        ),
    )
    def write_file(file_path: str, content: str, overwrite: bool = False) -> str:
        return _safe_call(service.write_file, file_path, content, overwrite)

    @server.tool(
        annotations=ToolAnnotations(read_only_hint=False, destructive_hint=True),
        title="Apply patches",
        description=(
            "Apply a JSON array of unique replacements [{\"file\", \"find\", \"replace\"}]. "
            "Creates pre-edit snapshots in .gemini_fan_snapshots and returns a structured JSON report."
        ),
    )
    def apply_patches(patches_json: str) -> str:
        return _safe_call(service.apply_patches, patches_json)

    @server.tool(
        annotations=ToolAnnotations(read_only_hint=False, destructive_hint=True),
        title="Execute shell command",
        description=(
            "Execute one serialized shell command inside an approved workspace using a "
            "sanitized environment. Returns structured JSON with exit_code, timed_out, and output."
        ),
    )
    def exec_shell(cmd: str, workdir: str, timeout: int = 60) -> str:
        return _safe_call(service.exec_shell, cmd, workdir, timeout)

    return server, cfg


def run_mcp_server(settings: FanSettings | None = None) -> None:
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(levelname)s [%(name)s] %(message)s",
    )
    server, cfg = build_mcp_server(settings)
    log = logging.getLogger("gemini_fan")
    log.info("Gemini Fan MCP listening on http://%s:%d%s", cfg.bind_host, cfg.bind_port, cfg.endpoint_path)
    log.info("Approved workspaces: %s", [str(w) for w in cfg.workspaces])
    log.info("Write mode: %s | Shell execution enabled: %s", cfg.write_mode, cfg.allow_shell)

    hosts = list(cfg.public_hosts)
    transport_security = TransportSecuritySettings(
        enable_dns_rebinding_protection=True,
        allowed_hosts=["127.0.0.1:*", "localhost:*", "[::1]:*"] + hosts,
        allowed_origins=["http://127.0.0.1:*", "http://localhost:*"] + [f"https://{h}" for h in hosts],
    )
    server.run(
        transport="streamable-http",
        host=cfg.bind_host,
        port=cfg.bind_port,
        streamable_http_path=cfg.endpoint_path,
        transport_security=transport_security,
    )
