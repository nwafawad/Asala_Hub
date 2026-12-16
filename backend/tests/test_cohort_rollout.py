"""Rollout settings must remain opt-in on existing installations."""
import pytest
from pydantic import ValidationError

from app.core.config import Settings


def test_cohort_mode_is_explicit(monkeypatch):
    monkeypatch.delenv("COHORT_MODE", raising=False)
    assert Settings(_env_file=None).COHORT_MODE == "off"
    assert Settings(_env_file=None, COHORT_MODE="prepare").COHORT_MODE == "prepare"
    with pytest.raises(ValidationError):
        Settings(_env_file=None, COHORT_MODE="enabled")
