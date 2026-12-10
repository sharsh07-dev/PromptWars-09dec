"""Pytest session bootstrap ensuring hermetic execution without local Postgres or .env."""

import os

os.environ.setdefault("DATABASE_URL", "sqlite+aiosqlite:///:memory:")
os.environ.setdefault("LLM_PROVIDER", "deterministic")
