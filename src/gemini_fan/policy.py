"""Security sandbox and shell execution policies for Gemini Fan."""

from __future__ import annotations

import os
import re
from pathlib import Path

from .settings import LIMITS, SNAPSHOT_FOLDER

_BLOCKED_FILENAMES: frozenset[str] = frozenset(
    {
        ".env",
        ".npmrc",
        ".pypirc",
        ".netrc",
        ".htpasswd",
        "id_rsa",
        "id_dsa",
        "id_ecdsa",
        "id_ed25519",
    }
)
_BLOCKED_PREFIXES: tuple[str, ...] = (
    ".env.",
    "id_rsa.",
    "id_dsa.",
    "id_ecdsa.",
    "id_ed25519.",
)
_BLOCKED_EXTENSIONS: tuple[str, ...] = (
    ".env",
    ".pem",
    ".key",
    ".p12",
    ".pfx",
    ".jks",
    ".keystore",
)
_BLOCKED_KEYWORDS: tuple[str, ...] = (
    "secret",
    "credentials",
    "private_key",
    "private-key",
)
_BLOCKED_DIRS: frozenset[str] = frozenset({".ssh", ".aws", ".gnupg"})
_IMMUTABLE_DIRS: frozenset[str] = frozenset({".git", SNAPSHOT_FOLDER})

_SECRET_ENV_PATTERN = re.compile(
    r"(SECRET|TOKEN|PASSWORD|PASSWD|CREDENTIAL|API[_-]?KEY|PRIVATE[_-]?KEY|"
    r"AUTH[_-]?KEY|ACCESS[_-]?KEY|^AWS_|^AZURE_|^GCP_|^GOOGLE_APPLICATION|"
    r"^GEMINI_API|^OPENAI_|^ANTHROPIC_|^GH_TOKEN|^GITHUB_TOKEN|^NPM_TOKEN)",
    re.IGNORECASE,
)


def looks_binary(path: Path) -> bool:
    """Inspect leading bytes for NUL bytes to avoid reading or patching binary data."""
    with path.open("rb") as stream:
        return b"\x00" in stream.read(LIMITS.binary_probe_bytes)


class WorkspaceSandbox:
    """Confines every filesystem operation to approved workspaces and blocks secrets."""

    def __init__(self, workspaces: tuple[Path, ...]) -> None:
        self._roots = tuple(root.resolve() for root in workspaces)

    @property
    def roots(self) -> tuple[Path, ...]:
        return self._roots

    def owner_root(self, candidate: Path) -> Path | None:
        try:
            canonical = candidate.resolve()
        except OSError:
            return None
        for root in self._roots:
            try:
                canonical.relative_to(root)
                return root
            except ValueError:
                continue
        return None

    def within_sandbox(self, candidate: Path) -> bool:
        return self.owner_root(candidate) is not None

    @staticmethod
    def matches_secret_name(filename: str) -> bool:
        low = filename.lower()
        if low in _BLOCKED_FILENAMES:
            return True
        if any(low.startswith(p) for p in _BLOCKED_PREFIXES):
            return True
        if any(low.endswith(ext) for ext in _BLOCKED_EXTENSIONS):
            return True
        return any(kw in low for kw in _BLOCKED_KEYWORDS)

    def is_secret(self, path: Path) -> bool:
        """Check both raw path and canonical symlink target against secret rules."""
        paths_to_check = [path]
        try:
            canonical = path.resolve()
            if canonical != path:
                paths_to_check.append(canonical)
        except OSError:
            return True

        for item in paths_to_check:
            if self.matches_secret_name(item.name):
                return True
            if any(part.lower() in _BLOCKED_DIRS for part in item.parts[:-1]):
                return True
        return False

    def is_immutable(self, canonical: Path) -> bool:
        root = self.owner_root(canonical)
        if root is None:
            return True
        try:
            parts = canonical.relative_to(root).parts
        except ValueError:
            return True
        return any(part in _IMMUTABLE_DIRS for part in parts)

    def resolve_safe_path(self, raw: str, *, write: bool = False) -> Path:
        if not raw or not raw.strip():
            raise ValueError("path cannot be empty")
        candidate = Path(raw)
        if not candidate.is_absolute():
            raise ValueError(
                f"absolute path required (received {raw!r}); approved workspaces: "
                f"{[str(r) for r in self._roots]}"
            )
        try:
            canonical = candidate.resolve()
        except OSError as exc:
            raise ValueError(f"unable to resolve path {raw!r}: {exc}") from exc

        if not self.within_sandbox(canonical):
            raise ValueError(
                f"blocked: {raw!r} is outside approved workspaces {[str(r) for r in self._roots]}"
            )
        if self.is_secret(candidate) or self.is_secret(canonical):
            raise ValueError(
                f"blocked: {raw!r} matches a protected secret file or folder pattern"
            )
        if write and self.is_immutable(canonical):
            raise ValueError(
                f"blocked: modifying protected directories ({', '.join(sorted(_IMMUTABLE_DIRS))}) is forbidden"
            )
        return canonical

    def resolve_workdir(self, raw_dir: str) -> Path:
        canonical = self.resolve_safe_path(raw_dir, write=False)
        if not canonical.is_dir():
            raise ValueError(f"working directory does not exist or is not a folder: {canonical}")
        return canonical


class ShellPolicy:
    """Controls whether shell commands may run and strips secret host environment variables."""

    def __init__(self, *, allow_shell: bool = False, allowlist: tuple[str, ...] = ()) -> None:
        self._allow_shell = allow_shell
        self._allowlist = tuple(p.strip() for p in allowlist if p.strip())

    def check_command(self, cmd: str) -> str:
        if not self._allow_shell:
            raise ValueError(
                "shell execution is disabled (enable allow_shell in Gemini Fan Studio or set GEMINI_FAN_ALLOW_SHELL=1)"
            )
        cleaned = (cmd or "").strip()
        if not cleaned:
            raise ValueError("command cannot be empty")
        if self._allowlist:
            permitted = any(
                cleaned == prefix or cleaned.startswith(prefix + " ")
                for prefix in self._allowlist
            )
            if not permitted:
                raise ValueError(
                    f"command denied by shell_allowlist; permitted prefixes: {list(self._allowlist)}"
                )
        return cleaned

    @staticmethod
    def clean_environment() -> dict[str, str]:
        return {
            k: v for k, v in os.environ.items() if not _SECRET_ENV_PATTERN.search(k)
        }
