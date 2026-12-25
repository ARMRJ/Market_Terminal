"""Saving an export from the desktop window."""

import importlib.util
from pathlib import Path

PATH = Path(__file__).resolve().parents[2] / "desktop" / "launcher.py"


def test_saving_never_replaces_a_file(tmp_path: Path) -> None:
    spec = importlib.util.spec_from_file_location("launcher", PATH)
    assert spec and spec.loader
    launcher = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(launcher)

    names = [launcher.write_new_file(tmp_path / "data", bytes([i])).name for i in range(3)]
    assert names == ["data.xlsx", "data (2).xlsx", "data (3).xlsx"]
    assert (tmp_path / "data.xlsx").read_bytes() == bytes([0])
