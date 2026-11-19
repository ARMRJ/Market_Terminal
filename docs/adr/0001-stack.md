# 0001: Technology stack

Status: accepted (2026-11-18)

## Context
Solo developer, personal use, must scale later and swap data providers easily. Comfortable with Python, TypeScript and SQL. Wants an institutional, modern look.

## Decision
- **Backend:** Python, FastAPI, Pydantic v2, pydantic-settings. DuckDB (+ Parquet) as the store behind repository classes. Polars for transforms, httpx for providers, APScheduler for in-process ingest. pytest, ruff, pyright.
- **Front end:** Vite, React, strict TypeScript. shadcn/ui conventions on Tailwind for components, AG Grid Community for tables, ECharts for G (superseded by 0003: Lightweight Charts for G, KLineChart for GP), dnd-kit for the tab strip, dockview for panel docking (when needed), Zustand for client state, TanStack Query for server data. Biome, Vitest.
- **Contract:** the FastAPI OpenAPI schema is the source of truth; the TS client is generated from it (openapi-typescript) once real endpoints exist.
- **Desktop:** pywebview (see 0002).

## Consequences
- One language per side; few tools to maintain.
- Moving to Postgres/TimescaleDB later only touches the store layer.
- **Deviation:** uv and just were planned but aren't installed on the dev machine (uv via mise couldn't install). We use `python -m venv` + pip with a standard `pyproject.toml`, and a Makefile. Switching to uv later needs no project changes.
- The venv uses `--system-site-packages` so pywebview can reach the system's PyGObject/WebKitGTK.
