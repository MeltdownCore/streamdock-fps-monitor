#!/usr/bin/env python3
"""Build the native built-in FPS monitor helper (FpsBuiltin.exe).

Run from the project folder:
  python tools/build_native.py

Needs MinGW-w64 g++ (in PATH, or set CXX). The built executable is written to
assets/bin/FpsBuiltin.exe and copied into the plugin by tools/build.py.
"""

from __future__ import annotations

import glob
import os
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "native" / "FpsBuiltin.cpp"
OUT = ROOT / "assets" / "bin" / "FpsBuiltin.exe"


def find_cxx():
    for name in (os.environ.get("CXX"), "g++", "x86_64-w64-mingw32-g++"):
        if name:
            found = shutil.which(name)
            if found:
                return found
    local = os.environ.get("LOCALAPPDATA", "")
    if local:
        pattern = os.path.join(local, "Microsoft", "WinGet", "Packages", "*WinLibs*", "**", "bin", "g++.exe")
        for hit in glob.glob(pattern, recursive=True):
            return hit
    raise SystemExit("g++ (MinGW-w64) was not found. Set CXX or install MinGW-w64.")


def main():
    if not SRC.exists():
        raise SystemExit(f"Missing source: {SRC}")
    cxx = find_cxx()
    OUT.parent.mkdir(parents=True, exist_ok=True)
    cmd = [
        cxx, "-O2", "-std=c++17", "-Wall", "-Wextra",
        "-static", "-static-libgcc", "-static-libstdc++", "-s",
        "-o", str(OUT), str(SRC),
        "-ld3d11", "-ldxgi", "-luser32", "-lwinmm", "-lole32",
    ]
    print("$ " + " ".join(str(c) for c in cmd))
    subprocess.run(cmd, check=True, cwd=str(ROOT))
    data = OUT.read_bytes()
    if data[:2] != b"MZ":
        raise SystemExit("Built file is not a Windows executable")
    print(f"Built {OUT.relative_to(ROOT)} ({len(data) / 1024:.1f} KB)")


if __name__ == "__main__":
    main()
