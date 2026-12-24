#!/usr/bin/env python3
"""Gemini Fan — Unified CLI entrypoint (`ui`, `serve`, `test`)."""

from __future__ import annotations

import argparse
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent
SRC_DIR = ROOT / "src"
if str(SRC_DIR) not in sys.path:
    sys.path.insert(0, str(SRC_DIR))


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="gemini_fan",
        description="Gemini Fan — Local MCP workspace bridge & management studio",
    )
    sub = parser.add_subparsers(dest="command", required=True)

    p_ui = sub.add_parser("ui", help="Start Gemini Fan Studio web management app")
    p_ui.add_argument("--host", default="127.0.0.1", help="Bind host (default: 127.0.0.1)")
    p_ui.add_argument("--port", type=int, default=8766, help="Bind port (default: 8766)")
    p_ui.add_argument("--no-browser", action="store_true", help="Do not auto-open browser")

    sub.add_parser("serve", help="Run the Streamable-HTTP MCP server directly")
    sub.add_parser("test", help="Run the built-in unit & security test suite")

    args = parser.parse_args(argv)

    if args.command == "ui":
        from gemini_fan.dashboard import run_studio

        run_studio(host=args.host, port=args.port, open_browser=not args.no_browser)
        return 0

    if args.command == "serve":
        from gemini_fan.mcp_entry import run_mcp_server

        run_mcp_server()
        return 0

    if args.command == "test":
        suite = unittest.defaultTestLoader.discover(str(ROOT / "tests"), pattern="test_*.py")
        runner = unittest.TextTestRunner(verbosity=2)
        result = runner.run(suite)
        return 0 if result.wasSuccessful() else 1

    return 1


if __name__ == "__main__":
    raise SystemExit(main())
