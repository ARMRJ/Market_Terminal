"""Desktop shell: runs the API in a background thread and opens a frameless pywebview window.

Usage (or `make desktop` / `make desktop-dev`):
- `python desktop/launcher.py`: production, serves frontend/dist
- `python desktop/launcher.py --dev`: loads the Vite dev server, starting it if it isn't running
"""

from __future__ import annotations

import argparse
import os
import secrets
import socket
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import webbrowser
from pathlib import Path

import uvicorn
import webview

from market_terminal.app import TOKEN_HEADER, create_app
from market_terminal.config import Settings

ROOT = Path(__file__).resolve().parent.parent
DIST = ROOT / "frontend" / "dist"
VITE_URL = "http://127.0.0.1:5173"
DEV_API_PORT = 8765  # must match frontend/vite.config.ts
STARTUP_TIMEOUT_S = 15
VITE_TIMEOUT_S = 30
EXPORT_TIMEOUT_S = 120
BACKGROUND = "#0d1015"  # --color-bg; avoids a white flash before the page paints


class Bridge:
    """Native actions exposed to the page as `window.pywebview.api`.

    pywebview exposes public attributes too, so everything else stays private.
    Data never goes through here: the page uses the HTTP API like any other client.
    """

    def __init__(self, token: str, port: int) -> None:
        self._token = token
        self._port = port
        self._window: webview.Window | None = None
        self._maximized = False

    def attach(self, window: webview.Window) -> None:
        self._window = window
        # Track the real state, including maximize/restore done by the window manager.
        window.events.maximized += lambda: self._set_maximized(True)
        window.events.restored += lambda: self._set_maximized(False)

    def _set_maximized(self, value: bool) -> None:
        self._maximized = value

    def get_token(self) -> str:
        return self._token

    def minimize(self) -> None:
        if self._window:
            self._window.minimize()

    def toggle_maximize(self) -> bool:
        if self._window:
            if self._maximized:
                self._window.restore()
            else:
                self._window.maximize()
            self._maximized = not self._maximized
        return self._maximized

    def close(self) -> None:
        if self._window:
            self._window.destroy()

    def open_url(self, url: str) -> bool:
        """Open a web link (e.g. a news article) in the system browser, not in our window.
        Only http(s): the page passes links that came from outside feeds."""
        if urllib.parse.urlparse(url).scheme not in ("http", "https"):
            return False
        return webbrowser.open(url)

    def save_export(self, query: str, filename: str) -> str | None:
        """Ask where to save an Excel export, then download it there from our own API (the
        webview has no downloads). `query` is the query string of /api/export/series.xlsx.
        Returns the path written, or None if cancelled. Errors reach the page as a rejected
        promise."""
        if not self._window:
            return None
        chosen = self._window.create_file_dialog(
            webview.FileDialog.SAVE,
            directory=str(Path.home()),
            save_filename=filename,
            file_types=("Excel workbook (*.xlsx)",),
        )
        if not chosen or not chosen[0]:
            return None
        request = urllib.request.Request(
            f"http://127.0.0.1:{self._port}/api/export/series.xlsx?{query}",
            headers={TOKEN_HEADER: self._token},
        )
        with urllib.request.urlopen(request, timeout=EXPORT_TIMEOUT_S) as response:
            content = response.read()
        return str(write_new_file(Path(chosen[0]), content))


def write_new_file(path: Path, content: bytes) -> Path:
    """Write an .xlsx without ever replacing a file: the GTK dialog doesn't ask before
    overwriting, so a taken name becomes "name (2).xlsx"."""
    if path.suffix.lower() != ".xlsx":
        path = path.with_name(path.name + ".xlsx")
    stem, n = path.stem, 2
    while True:
        try:
            with path.open("xb") as file:
                file.write(content)
            return path
        except FileExistsError:
            path = path.with_name(f"{stem} ({n}).xlsx")
            n += 1


def configure_webkit(*, x11: bool, dmabuf: bool) -> None:
    """Environment for GTK/WebKitGTK. Must run before the window starts (GTK loads lazily).

    Values already set in the user's environment win, so they can override from the shell.
    """
    if not dmabuf:
        # WebKitGTK's DMABUF renderer can leave the page unrepainted or ignoring the pointer
        # on Wayland compositors (seen on Hyprland). Many WebKitGTK apps ship with it off.
        os.environ.setdefault("WEBKIT_DISABLE_DMABUF_RENDERER", "1")
    if x11:
        os.environ["GDK_BACKEND"] = "x11"


def free_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def responds(url: str, headers: dict[str, str] | None = None) -> bool:
    try:
        request = urllib.request.Request(url, headers=headers or {})
        with urllib.request.urlopen(request, timeout=1) as response:
            return response.status == 200
    except (urllib.error.URLError, ConnectionError, TimeoutError):
        return False


def wait_for(url: str, timeout_s: float, headers: dict[str, str] | None = None) -> bool:
    deadline = time.monotonic() + timeout_s
    while time.monotonic() < deadline:
        if responds(url, headers):
            return True
        time.sleep(0.2)
    return False


def wait_until_healthy(port: int, token: str) -> None:
    url = f"http://127.0.0.1:{port}/api/health"
    if not wait_for(url, STARTUP_TIMEOUT_S, {TOKEN_HEADER: token}):
        sys.exit(
            f"API did not answer on port {port} within {STARTUP_TIMEOUT_S}s. "
            f"Is another copy of the app already using that port?"
        )


def ensure_vite() -> subprocess.Popen[bytes] | None:
    """Start the Vite dev server unless one is already running. Returns the process we started."""
    if responds(VITE_URL):
        return None
    print("Starting the Vite dev server…", flush=True)
    process = subprocess.Popen(["npm", "run", "dev"], cwd=ROOT / "frontend")
    if not wait_for(VITE_URL, VITE_TIMEOUT_S):
        process.terminate()
        sys.exit(f"Vite did not start on {VITE_URL} within {VITE_TIMEOUT_S}s (see output above)")
    return process


def start_api(port: int, token: str, static_dir: Path | None) -> uvicorn.Server:
    settings = Settings(api_token=token, static_dir=static_dir, port=port)
    server = uvicorn.Server(
        uvicorn.Config(create_app(settings), host="127.0.0.1", port=port, log_level="warning")
    )
    threading.Thread(target=server.run, name="api", daemon=True).start()
    return server


def main() -> None:
    parser = argparse.ArgumentParser(description="Market Terminal desktop app")
    parser.add_argument("--dev", action="store_true", help="load the Vite dev server")
    parser.add_argument("--debug", action="store_true", help="enable the web inspector")
    parser.add_argument(
        "--x11", action="store_true", help="run through XWayland instead of native Wayland"
    )
    parser.add_argument(
        "--framed", action="store_true", help="normal window frame (troubleshooting)"
    )
    parser.add_argument(
        "--dmabuf",
        action="store_true",
        help="keep WebKit's DMABUF renderer (off by default: it breaks repaint/input on some "
        "Wayland setups)",
    )
    args = parser.parse_args()
    configure_webkit(x11=args.x11, dmabuf=args.dmabuf)

    if not args.dev and not (DIST / "index.html").exists():
        sys.exit("frontend/dist is missing: run `make build` first (or use --dev)")

    token = secrets.token_urlsafe(32)
    # Dev uses the fixed port Vite proxies to; production picks any free port.
    port = DEV_API_PORT if args.dev else free_port()
    server = start_api(port, token, None if args.dev else DIST)
    wait_until_healthy(port, token)
    vite = ensure_vite() if args.dev else None

    bridge = Bridge(token, port)
    window = webview.create_window(
        "Market Terminal",
        VITE_URL if args.dev else f"http://127.0.0.1:{port}/",
        js_api=bridge,
        frameless=not args.framed,
        easy_drag=False,  # only elements marked .pywebview-drag-region move the window
        width=1440,
        height=900,
        # Keep this small. A tiling compositor (Hyprland) may give the window less space than
        # this, e.g. half a laptop screen; GTK then draws at the minimum size anyway, so the
        # page looks mis-scaled and clicks land in the wrong place.
        min_size=(480, 360),
        background_color=BACKGROUND,
    )
    if window is None:
        sys.exit("could not create the window")
    bridge.attach(window)
    try:
        webview.start(gui="gtk", debug=args.debug)
    finally:
        server.should_exit = True
        if vite is not None:
            vite.terminate()


if __name__ == "__main__":
    main()
