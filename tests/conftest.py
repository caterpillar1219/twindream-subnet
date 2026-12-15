"""Hermetic test isolation for TwinDream Subnet test suite (zero live LLM calls in CI)."""

from __future__ import annotations

from pathlib import Path

import pytest


@pytest.fixture(autouse=True)
def _isolate_judge_env_and_cache(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    """Ensure pytest never reads ambient JUDGE_API_KEY or touches ~/.cache."""
    monkeypatch.delenv("JUDGE_API_KEY", raising=False)
    monkeypatch.setenv("JUDGE_CACHE_PATH", str(tmp_path / "_isolated_judge_cache.json"))
