"""Gemini Fan — Local MCP workspace bridge and management studio."""

from .journal import ActivityJournal
from .policy import ShellPolicy, WorkspaceSandbox
from .settings import FanSettings
from .workspace import WorkspaceService

__version__ = "2.0.0"

__all__ = [
    "ActivityJournal",
    "FanSettings",
    "ShellPolicy",
    "WorkspaceSandbox",
    "WorkspaceService",
    "__version__",
]
