# 0002: Desktop shell with pywebview

Status: accepted, pending manual check on Arch (2026-11-18)

## Context
The app is a web front end that should feel like a native desktop terminal, with Chrome-style tabs in the title bar.

## Decision
- `desktop/launcher.py` starts Uvicorn in a background thread on 127.0.0.1 and opens a **frameless** pywebview window with the **GTK backend** (WebKitGTK 4.1 is installed; Qt6 WebEngine is the fallback, switch with `gui="qt"`).
- Production: FastAPI serves `frontend/dist` on the same origin as the API, on a random free port. Dev (`--dev`): the window loads Vite on :5173, which proxies `/api` to the API on :8765.
- **Security:** a random per-session token is generated at startup. The API rejects any `/api` request without it (header `X-MT-Token`). The page gets the token from the JS bridge, never from the URL, so other websites and local processes can't call the API.
- The JS bridge exposes only `get_token`, `minimize`, `toggle_maximize`, `close`. All data goes over HTTP so the API can move to a server later unchanged.
- Tabs are front-end components (dnd-kit), not separate webviews. Elements with `.pywebview-drag-region` move the window; `easy_drag` is off so clicks on tabs don't drag the window.

## Findings on Arch / Hyprland (Wayland, Intel UHD 620, WebKitGTK 2.54)
- Mouse unresponsive in the window: the launcher now sets `WEBKIT_DISABLE_DMABUF_RENDERER=1` by default (`--dmabuf` keeps the renderer). Works when maximized.
- Tiled to half screen, the page looked mis-scaled and clicks missed: `min_size` (900x560) was larger than the tile, so GTK drew at its minimum size inside a smaller area. Fixed by lowering `min_size` to 480x360. Rule: keep `min_size` well below half a laptop screen.
- Troubleshooting flags: `--x11` (XWayland), `--framed` (normal frame). Pass via `make desktop ARGS="..."`.

## To verify on Arch (manual, not possible from the build sandbox)
- Window opens frameless with no white flash; dragging the empty title-bar area moves it; double-click maximizes and restores.
- Minimize, maximize/restore and close buttons work; the icon matches the state.
- Ctrl+T/W/Tab reach the app (not swallowed by WebKitGTK).
- Under Wayland (Hyprland/Omarchy), check window dragging and maximize: some compositors restrict client-side moves. Record findings here.
