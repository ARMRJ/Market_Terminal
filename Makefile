# Market Terminal: common commands. Run `make help` for the list.

VENV := backend/.venv
PY   := $(VENV)/bin/python
BIN  := $(VENV)/bin
API_PORT := 8765

.PHONY: help install dev api web desktop desktop-dev build test lint format typecheck ingest load-indices gen-client check-yahoo check-weather

help:
	@grep -E '^[a-z-]+:.*## ' $(MAKEFILE_LIST) | awk -F':.*## ' '{printf "  %-12s %s\n", $$1, $$2}'

install: ## Create the Python venv (with system GTK bindings) and install all dependencies
	test -d $(VENV) || /usr/bin/python3 -m venv --system-site-packages $(VENV)
	$(PY) -m pip install -e "backend[dev]"
	cd frontend && npm install

dev: ## Browser dev: API with reload + Vite, open http://127.0.0.1:5173
	trap 'kill 0' EXIT; $(MAKE) api & $(MAKE) web & wait

api: ## API only, no token, auto-reload
	$(BIN)/uvicorn market_terminal.app:create_app --factory --reload --reload-dir backend/src --app-dir backend/src --port $(API_PORT)

web: ## Vite dev server only
	cd frontend && npm run dev

desktop: build ## Desktop app on the production build (extra flags: ARGS="--x11 --framed")
	$(PY) desktop/launcher.py $(ARGS)

desktop-dev: ## Desktop app with hot reload (starts Vite if it isn't running)
	$(PY) desktop/launcher.py --dev --debug $(ARGS)

ingest: ## Fetch what's missing for all series, or force one: SERIES="FX:USDCAD" (close the app first)
	$(PY) -m market_terminal.ingest $(SERIES)

load-indices: ## Add S&P 500 and S&P/TSX Composite stocks and sector ETFs (close the app first): ARGS="etfs"
	$(PY) -m market_terminal.ingest.indices $(ARGS)

check-yahoo: ## Test Yahoo Finance directly, bypassing the app: make check-yahoo SYMBOL=AAPL
	$(PY) -c "from market_terminal.adapters.yahoo import YahooFinance as Y; y = Y(); print(y.lookup('$(or $(SYMBOL),AAPL)')); print(len(y.fetch('$(or $(SYMBOL),AAPL)').bars), 'bars')"

check-weather: ## Test the live weather sources, bypassing the app: make check-weather PLACE="Quebec"
	$(PY) -m market_terminal.weather "$(or $(PLACE),Montreal)"

gen-client: ## Regenerate the TypeScript API types from the backend's OpenAPI schema
	$(PY) -c "import json; from market_terminal.app import create_app; print(json.dumps(create_app().openapi(), indent=2))" > frontend/openapi.json
	cd frontend && npx --yes openapi-typescript@7.13.0 openapi.json -o src/api/schema.d.ts

build: ## Production build of the front end
	cd frontend && npm run build

test: ## All tests
	cd backend && .venv/bin/pytest -q
	cd frontend && npm test

lint: ## Lint and format checks, plus type checks
	cd backend && .venv/bin/ruff check . ../desktop && .venv/bin/ruff format --check . ../desktop
	cd frontend && npm run lint
	$(MAKE) typecheck

typecheck: ## Type checks only
	cd backend && .venv/bin/pyright
	cd frontend && npm run typecheck

format: ## Auto-format everything
	cd backend && .venv/bin/ruff check --fix . ../desktop && .venv/bin/ruff format . ../desktop
	cd frontend && npm run format
