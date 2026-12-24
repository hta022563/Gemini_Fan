"""Minimal calculator module for testing Gemini Fan workspace tools."""

from __future__ import annotations

DEMO_TAG = "GEMINI_FAN_DEMO_WORKSPACE"


def add(a: float, b: float) -> float:
    return a + b


def multiply(a: float, b: float) -> float:
    return a * b


if __name__ == "__main__":
    print(f"{DEMO_TAG}: 2 + 3 = {add(2, 3)}")
