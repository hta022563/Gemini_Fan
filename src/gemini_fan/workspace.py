"""Workspace operations exposed as MCP tools by Gemini Fan."""

from __future__ import annotations

import json
import os
import shutil
import signal
import subprocess
import tempfile
import threading
import time
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .journal import ActivityJournal
from .policy import ShellPolicy, WorkspaceSandbox, looks_binary
from .settings import EXCLUDED_FOLDERS, LIMITS, SNAPSHOT_FOLDER


@dataclass(frozen=True)
class PatchItem:
    raw_file: str
    resolved_file: Path
    find_text: str
    replace_text: str


def _human_size(num_bytes: int) -> str:
    if num_bytes < 1024:
        return f"{num_bytes} B"
    if num_bytes < 1024 * 1024:
        return f"{num_bytes / 1024:.1f} KB"
    return f"{num_bytes / (1024 * 1024):.1f} MB"


def _git_snapshot_ref(workspace: Path) -> str | None:
    if not (workspace / ".git").exists():
        return None
    try:
        proc = subprocess.run(
            ["git", "stash", "create"],
            cwd=str(workspace),
            capture_output=True,
            text=True,
            timeout=15,
            check=False,
        )
    except (subprocess.SubprocessError, OSError):
        return None
    if proc.returncode != 0:
        return None
    ref = (proc.stdout or "").strip()
    return ref or None


def _prune_old_snapshots(workspace: Path, keep: int = LIMITS.max_snapshots_per_workspace) -> int:
    snap_root = workspace / SNAPSHOT_FOLDER
    if not snap_root.is_dir() or keep < 1:
        return 0
    try:
        entries = sorted((p for p in snap_root.iterdir() if p.is_dir()), key=lambda p: p.name)
    except OSError:
        return 0
    excess = len(entries) - keep
    if excess <= 0:
        return 0
    removed = 0
    for old_dir in entries[:excess]:
        try:
            shutil.rmtree(old_dir, ignore_errors=True)
            removed += 1
        except OSError:
            continue
    return removed


def _kill_process_tree(proc: subprocess.Popen[str]) -> None:
    if os.name == "nt":
        try:
            subprocess.run(
                ["taskkill", "/F", "/T", "/PID", str(proc.pid)],
                capture_output=True,
                timeout=10,
                check=False,
            )
            return
        except (subprocess.SubprocessError, OSError):
            pass
    else:
        try:
            os.killpg(proc.pid, signal.SIGKILL)
            return
        except (ProcessLookupError, PermissionError, OSError):
            pass
    try:
        proc.kill()
    except OSError:
        pass


class WorkspaceService:
    """Implements the guarded workspace operations for Gemini Fan."""

    def __init__(
        self,
        sandbox: WorkspaceSandbox,
        shell_policy: ShellPolicy,
        journal: ActivityJournal,
        *,
        read_only: bool = False,
        write_mode: str | None = None,
    ) -> None:
        self._sandbox = sandbox
        self._shell = shell_policy
        self._journal = journal
        if write_mode is not None:
            self._write_mode = write_mode
        else:
            self._write_mode = "read_only" if read_only else "full"
        self._read_only = self._write_mode == "read_only"
        self._shell_mutex = threading.Lock()

    def _require_writable(self, action: str, target: Path | None = None) -> None:
        if self._write_mode == "read_only":
            raise ValueError(
                f"{action} is disabled while Read-Only Mode is enabled in Gemini Fan"
            )
        if self._write_mode == "md_only":
            if action == "exec_shell":
                raise ValueError(
                    "exec_shell is disabled while Markdown-Only (.md) Mode is enabled in Gemini Fan"
                )
            if target is not None and target.suffix.lower() != ".md":
                raise ValueError(
                    f"{action} blocked by Markdown-Only (.md) Mode: only .md files may be modified (got {target.name!r})"
                )

    # ------------------------------------------------------------------
    # 1. inspect_directory
    # ------------------------------------------------------------------
    def inspect_directory(self, directory: str, depth: int = 3) -> str:
        t0 = time.perf_counter()
        try:
            root = self._sandbox.resolve_safe_path(directory)
            if not root.is_dir():
                raise ValueError(f"not a directory: {root}")
            max_depth = min(max(int(depth), 1), LIMITS.max_tree_depth)
            rendered = self._render_tree(root, max_depth)
            self._journal.write("inspect_directory", str(root), (time.perf_counter() - t0) * 1000, "ok")
            return rendered
        except Exception as exc:
            self._journal.write("inspect_directory", directory, (time.perf_counter() - t0) * 1000, "error", str(exc))
            raise

    def _render_tree(self, root: Path, max_depth: int) -> str:
        lines: list[str] = [f"{root.name}/ ({root})"]
        reached_cap = False

        def walk(current: Path, prefix: str, level: int) -> None:
            nonlocal reached_cap
            if len(lines) >= LIMITS.max_tree_nodes:
                reached_cap = True
                return
            try:
                children = sorted(
                    current.iterdir(),
                    key=lambda p: (not p.is_dir(), p.name.lower()),
                )
            except (PermissionError, OSError) as exc:
                lines.append(f"{prefix}└── [unreadable: {exc}]")
                return

            visible: list[Path] = []
            for entry in children:
                if not self._sandbox.within_sandbox(entry):
                    continue
                try:
                    if entry.is_dir() and entry.name in EXCLUDED_FOLDERS:
                        continue
                except OSError:
                    continue
                visible.append(entry)

            for idx, entry in enumerate(visible):
                if len(lines) >= LIMITS.max_tree_nodes:
                    reached_cap = True
                    return
                is_last = idx == len(visible) - 1
                branch = "└── " if is_last else "├── "
                next_prefix = prefix + ("    " if is_last else "│   ")
                try:
                    is_dir = entry.is_dir()
                except OSError:
                    continue

                if is_dir:
                    lines.append(f"{prefix}{branch}{entry.name}/")
                    if level < max_depth:
                        walk(entry, next_prefix, level + 1)
                elif self._sandbox.is_secret(entry):
                    lines.append(f"{prefix}{branch}{entry.name} [redacted]")
                else:
                    try:
                        sz = _human_size(entry.stat().st_size)
                    except OSError:
                        sz = "?"
                    lines.append(f"{prefix}{branch}{entry.name} ({sz})")

        walk(root, "", 1)
        if reached_cap:
            lines.append(f"... [truncated at {LIMITS.max_tree_nodes} entries]")
        return "\n".join(lines)

    # ------------------------------------------------------------------
    # 2. view_file
    # ------------------------------------------------------------------
    def view_file(self, file_path: str, from_line: int = 1, to_line: int = 200) -> str:
        t0 = time.perf_counter()
        try:
            target = self._sandbox.resolve_safe_path(file_path)
            if not target.is_file():
                raise FileNotFoundError(f"file not found: {target}")
            if looks_binary(target):
                raise ValueError(f"binary file cannot be viewed as text: {target}")

            start = max(int(from_line), 1)
            end = int(to_line) if to_line is not None else start + LIMITS.max_view_lines - 1
            if end < start:
                raise ValueError(f"to_line ({end}) must be >= from_line ({start})")

            requested = end - start + 1
            max_lines = min(requested, LIMITS.max_view_lines)
            line_capped = max_lines < requested

            raw_lines: list[str] = []
            with target.open("r", encoding="utf-8", errors="replace") as fh:
                for _ in range(start - 1):
                    if fh.readline() == "":
                        break
                for _ in range(max_lines):
                    line = fh.readline()
                    if line == "":
                        break
                    raw_lines.append(line.rstrip("\r\n"))

            if not raw_lines:
                out = f"# {target}\n(no lines in range {start}..{end})"
            else:
                formatted: list[str] = []
                used_bytes = 0
                byte_capped = False
                for offset, text in enumerate(raw_lines):
                    row = f"L{start + offset:04d}: {text}"
                    size = len(row.encode("utf-8", errors="replace")) + 1
                    if formatted and used_bytes + size > LIMITS.max_view_bytes:
                        byte_capped = True
                        break
                    formatted.append(row)
                    used_bytes += size

                actual_end = start + len(formatted) - 1
                header = f"# {target} (lines {start}-{actual_end})"
                body = "\n".join(formatted)
                note = "\n[... truncated by Gemini Fan output limit ...]" if (line_capped or byte_capped) else ""
                out = f"{header}\n{body}{note}"

            self._journal.write("view_file", str(target), (time.perf_counter() - t0) * 1000, "ok")
            return out
        except Exception as exc:
            self._journal.write("view_file", file_path, (time.perf_counter() - t0) * 1000, "error", str(exc))
            raise

    # ------------------------------------------------------------------
    # 3. find_in_files
    # ------------------------------------------------------------------
    def find_in_files(
        self,
        query: str,
        directory: str,
        limit: int = 50,
        case_sensitive: bool = True,
    ) -> str:
        t0 = time.perf_counter()
        try:
            root = self._sandbox.resolve_safe_path(directory)
            if not root.is_dir():
                raise ValueError(f"not a directory: {root}")
            if not query:
                raise ValueError("query cannot be empty")
            if len(query) > LIMITS.max_search_query_chars:
                raise ValueError(f"query exceeds {LIMITS.max_search_query_chars} chars")

            max_hits = min(max(int(limit), 1), LIMITS.max_search_hits)
            needle = query if case_sensitive else query.lower()
            matches: list[str] = []
            used_bytes = 0
            capped = False

            def scan_dir(current: Path) -> None:
                nonlocal capped
                if capped:
                    return
                try:
                    entries = sorted(current.iterdir(), key=lambda p: p.name.lower())
                except (PermissionError, OSError):
                    return
                for entry in entries:
                    if capped:
                        return
                    if not self._sandbox.within_sandbox(entry):
                        continue
                    try:
                        if entry.is_dir():
                            if entry.name not in EXCLUDED_FOLDERS:
                                scan_dir(entry)
                        elif entry.is_file() and not self._sandbox.is_secret(entry):
                            scan_file(entry)
                    except (PermissionError, OSError):
                        continue

            def scan_file(file_path: Path) -> None:
                nonlocal used_bytes, capped
                try:
                    if file_path.stat().st_size > LIMITS.max_search_file_bytes:
                        return
                    if looks_binary(file_path):
                        return
                    with file_path.open("r", encoding="utf-8", errors="replace") as fh:
                        for lineno, line in enumerate(fh, start=1):
                            hay = line if case_sensitive else line.lower()
                            if needle not in hay:
                                continue
                            snippet = line.strip()
                            if len(snippet) > LIMITS.max_snippet_chars:
                                snippet = snippet[: LIMITS.max_snippet_chars] + "..."
                            hit = f"{file_path}:{lineno}: {snippet}"
                            hbytes = len(hit.encode("utf-8", errors="replace")) + 1
                            if len(matches) >= max_hits or (
                                matches and used_bytes + hbytes > LIMITS.max_search_output_bytes
                            ):
                                capped = True
                                return
                            matches.append(hit)
                            used_bytes += hbytes
                except OSError:
                    return

            scan_dir(root)
            if not matches:
                out = f"(no matches for {query!r} in {root})"
            else:
                out = "\n".join(matches)
                if capped:
                    out += "\n[... search cap reached ...]"

            self._journal.write(
                "find_in_files",
                str(root),
                (time.perf_counter() - t0) * 1000,
                "ok",
                {"query": query[:120], "hits": len(matches), "case_sensitive": case_sensitive},
            )
            return out
        except Exception as exc:
            self._journal.write("find_in_files", directory, (time.perf_counter() - t0) * 1000, "error", str(exc))
            raise

    # ------------------------------------------------------------------
    # 4. write_file
    # ------------------------------------------------------------------
    def write_file(self, file_path: str, content: str, overwrite: bool = False) -> str:
        t0 = time.perf_counter()
        try:
            self._require_writable("write_file")
            if not isinstance(content, str):
                raise ValueError("content must be a string")
            if "\x00" in content:
                raise ValueError("binary content (NUL byte) is not allowed in write_file")
            raw_bytes = content.encode("utf-8", errors="replace")
            if len(raw_bytes) > LIMITS.max_write_file_bytes:
                raise ValueError(f"content exceeds {LIMITS.max_write_file_bytes} bytes")

            target = self._sandbox.resolve_safe_path(file_path, write=True)
            self._require_writable("write_file", target)
            root = self._sandbox.owner_root(target)
            if root is None:
                raise ValueError("target path is outside approved workspaces")
            if target.is_dir():
                raise ValueError(f"target path is a directory: {target}")

            existed = target.exists()
            if existed and not overwrite:
                raise ValueError(
                    f"file already exists (pass overwrite=True to replace): {target}"
                )
            if existed and looks_binary(target):
                raise ValueError(f"binary file cannot be overwritten: {target}")

            snapshot_path: str | None = None
            git_ref: str | None = None
            if existed:
                stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S_%fZ")
                snap_dir = root / SNAPSHOT_FOLDER / stamp
                rel = target.relative_to(root)
                snap_file = snap_dir / rel
                snap_file.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(str(target), str(snap_file))
                snapshot_path = str(snap_file)
                git_ref = _git_snapshot_ref(root)
                _prune_old_snapshots(root)

            target.parent.mkdir(parents=True, exist_ok=True)
            fd, tmp_path = tempfile.mkstemp(dir=str(target.parent), prefix=".gf-write-", suffix=".tmp")
            try:
                with os.fdopen(fd, "w", encoding="utf-8", newline="") as fh:
                    fh.write(content)
                os.replace(tmp_path, str(target))
            except OSError:
                try:
                    os.unlink(tmp_path)
                except OSError:
                    pass
                raise

            summary = {
                "ok": True,
                "file": str(target),
                "created": not existed,
                "bytes": len(raw_bytes),
                "snapshot": snapshot_path,
                "git_ref": git_ref,
            }
            self._journal.write(
                "write_file",
                str(target),
                (time.perf_counter() - t0) * 1000,
                "ok",
                {"created": not existed, "bytes": len(raw_bytes)},
            )
            return json.dumps(summary, indent=2, ensure_ascii=False)
        except Exception as exc:
            self._journal.write("write_file", file_path, (time.perf_counter() - t0) * 1000, "error", str(exc))
            raise

    # ------------------------------------------------------------------
    # 5. apply_patches
    # ------------------------------------------------------------------
    def apply_patches(self, patches_json: str) -> str:
        t0 = time.perf_counter()
        try:
            self._require_writable("apply_patches")
            patches = self._parse_patches(patches_json)
            for patch in patches:
                self._require_writable("apply_patches", patch.resolved_file)
            stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S_%fZ")

            touched_roots = sorted(
                {r for p in patches if (r := self._sandbox.owner_root(p.resolved_file)) is not None},
                key=str,
            )
            snapshot_dirs: dict[Path, Path] = {}
            git_refs: dict[str, str] = {}
            for root in touched_roots:
                snap = root / SNAPSHOT_FOLDER / stamp
                snap.mkdir(parents=True, exist_ok=True)
                snapshot_dirs[root] = snap
                _prune_old_snapshots(root)
                ref = _git_snapshot_ref(root)
                if ref:
                    git_refs[str(root)] = ref

            snapshotted: set[Path] = set()
            outcomes: list[dict[str, Any]] = []

            for patch in patches:
                target = patch.resolved_file
                root = self._sandbox.owner_root(target)
                if root is None:
                    outcomes.append({"file": patch.raw_file, "ok": False, "error": "outside sandbox"})
                    continue
                if not target.is_file():
                    outcomes.append({"file": patch.raw_file, "ok": False, "error": "file does not exist"})
                    continue
                try:
                    if looks_binary(target):
                        outcomes.append({"file": patch.raw_file, "ok": False, "error": "binary file rejected"})
                        continue
                except OSError as exc:
                    outcomes.append({"file": patch.raw_file, "ok": False, "error": f"read error: {exc}"})
                    continue

                rel = target.relative_to(root)
                snap_file = snapshot_dirs[root] / rel
                if target not in snapshotted:
                    try:
                        snap_file.parent.mkdir(parents=True, exist_ok=True)
                        shutil.copy2(str(target), str(snap_file))
                        snapshotted.add(target)
                    except OSError as exc:
                        outcomes.append({"file": patch.raw_file, "ok": False, "error": f"snapshot failed: {exc}"})
                        continue

                try:
                    with target.open("r", encoding="utf-8", errors="replace", newline="") as fh:
                        original = fh.read()
                except OSError as exc:
                    outcomes.append({"file": patch.raw_file, "ok": False, "error": f"read failed: {exc}"})
                    continue

                hits = original.count(patch.find_text)
                if hits == 0:
                    outcomes.append({"file": patch.raw_file, "ok": False, "error": "find text not found"})
                    continue
                if hits > 1:
                    outcomes.append(
                        {
                            "file": patch.raw_file,
                            "ok": False,
                            "error": f"ambiguous match ({hits} occurrences; must be unique)",
                        }
                    )
                    continue

                updated = original.replace(patch.find_text, patch.replace_text, 1)
                fd, tmp_path = tempfile.mkstemp(dir=str(target.parent), prefix=".gf-patch-", suffix=".tmp")
                try:
                    with os.fdopen(fd, "w", encoding="utf-8", newline="") as fh:
                        fh.write(updated)
                    os.replace(tmp_path, str(target))
                except OSError as exc:
                    try:
                        os.unlink(tmp_path)
                    except OSError:
                        pass
                    outcomes.append({"file": patch.raw_file, "ok": False, "error": f"write failed: {exc}"})
                    continue

                outcomes.append({"file": patch.raw_file, "ok": True, "snapshot": str(snap_file)})

            summary = {
                "applied": sum(1 for item in outcomes if item["ok"]),
                "total": len(outcomes),
                "snapshot_dirs": [str(d) for d in snapshot_dirs.values()],
                "git_refs": git_refs,
                "results": outcomes,
            }
            self._journal.write(
                "apply_patches",
                ",".join(o["file"] for o in outcomes),
                (time.perf_counter() - t0) * 1000,
                "ok",
                {"applied": summary["applied"], "total": summary["total"]},
            )
            return json.dumps(summary, indent=2, ensure_ascii=False)
        except Exception as exc:
            self._journal.write(
                "apply_patches",
                f"bytes={len(patches_json.encode('utf-8', errors='replace'))}",
                (time.perf_counter() - t0) * 1000,
                "error",
                str(exc),
            )
            raise

    def _parse_patches(self, patches_json: str) -> list[PatchItem]:
        if len(patches_json.encode("utf-8", errors="replace")) > LIMITS.max_patch_payload_bytes:
            raise ValueError(f"patches payload exceeds {LIMITS.max_patch_payload_bytes} bytes")
        try:
            data = json.loads(patches_json)
        except json.JSONDecodeError as exc:
            raise ValueError(f"invalid JSON in patches_json: {exc}") from exc
        if not isinstance(data, list) or not data:
            raise ValueError("patches_json must be a non-empty JSON array of {file, find, replace}")
        if len(data) > LIMITS.max_patches_per_call:
            raise ValueError(f"maximum {LIMITS.max_patches_per_call} patches allowed per call")

        parsed: list[PatchItem] = []
        for idx, item in enumerate(data):
            if not isinstance(item, dict):
                raise ValueError(f"patch[{idx}] must be an object")
            for field_name in ("file", "find", "replace"):
                if field_name not in item or not isinstance(item[field_name], str):
                    raise ValueError(f"patch[{idx}] requires string field {field_name!r}")
            if not item["file"].strip():
                raise ValueError(f"patch[{idx}].file cannot be empty")
            if item["find"] == "":
                raise ValueError(f"patch[{idx}].find cannot be empty")
            resolved = self._sandbox.resolve_safe_path(item["file"], write=True)
            parsed.append(
                PatchItem(
                    raw_file=item["file"],
                    resolved_file=resolved,
                    find_text=item["find"],
                    replace_text=item["replace"],
                )
            )
        return parsed

    # ------------------------------------------------------------------
    # 6. exec_shell
    # ------------------------------------------------------------------
    def exec_shell(self, cmd: str, workdir: str, timeout: int = 60) -> str:
        t0 = time.perf_counter()
        try:
            self._require_writable("exec_shell")
            clean_cmd = self._shell.check_command(cmd)
            cwd_path = self._sandbox.resolve_workdir(workdir)
            clamped_timeout = min(max(int(timeout), LIMITS.min_shell_timeout), LIMITS.max_shell_timeout)

            if not self._shell_mutex.acquire(blocking=False):
                raise ValueError("another shell command is currently running; please retry shortly")

            try:
                run_start = time.perf_counter()
                kwargs: dict[str, Any] = {
                    "shell": True,
                    "cwd": str(cwd_path),
                    "stdout": subprocess.PIPE,
                    "stderr": subprocess.PIPE,
                    "text": True,
                    "errors": "replace",
                    "env": self._shell.clean_environment(),
                }
                if os.name == "nt":
                    kwargs["creationflags"] = subprocess.CREATE_NEW_PROCESS_GROUP
                else:
                    kwargs["start_new_session"] = True

                proc = subprocess.Popen(clean_cmd, **kwargs)
                timed_out = False
                try:
                    stdout, stderr = proc.communicate(timeout=clamped_timeout)
                except subprocess.TimeoutExpired:
                    timed_out = True
                    _kill_process_tree(proc)
                    try:
                        stdout, stderr = proc.communicate(timeout=5)
                    except (subprocess.TimeoutExpired, OSError):
                        stdout = proc.stdout.read() if proc.stdout else ""
                        stderr = proc.stderr.read() if proc.stderr else ""

                duration_ms = round((time.perf_counter() - run_start) * 1000, 2)
                merged = (stdout or "") + ("\n" if stdout and stderr else "") + (stderr or "")
                merged = merged.rstrip("\r\n")
                raw_bytes = merged.encode("utf-8", errors="replace")
                truncated = len(raw_bytes) > LIMITS.max_shell_output_bytes
                if truncated:
                    merged = raw_bytes[: LIMITS.max_shell_output_bytes].decode("utf-8", errors="replace")
                    merged += "\n[... shell output truncated at 16 KB ...]"

                payload = {
                    "exit_code": proc.returncode,
                    "timed_out": timed_out,
                    "duration_ms": duration_ms,
                    "truncated": truncated,
                    "output": merged,
                }
            finally:
                self._shell_mutex.release()

            self._journal.write(
                "exec_shell",
                str(cwd_path),
                (time.perf_counter() - t0) * 1000,
                "ok",
                {"cmd": clean_cmd, "exit_code": payload["exit_code"], "timed_out": payload["timed_out"]},
            )
            return json.dumps(payload, indent=2, ensure_ascii=False)
        except Exception as exc:
            self._journal.write("exec_shell", workdir, (time.perf_counter() - t0) * 1000, "error", str(exc))
            raise
