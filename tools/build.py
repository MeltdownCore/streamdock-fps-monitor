#!/usr/bin/env python3
"""Build the FPS Monitor Stream Dock plugin, installer and release ZIP.

Run from the project folder:
  python tools/build.py                   # build with existing assets
  python tools/build.py --refresh-assets  # redraw icons and previews first
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "src"
ASSETS = ROOT / "assets"
TOOLS = ROOT / "tools"
PREVIEW = ROOT / "preview"
RELEASE = ROOT / "release"

PLUGIN_ID = "com.freebuff.streamdock.fpsmonitor"
PLUGIN_FOLDER = PLUGIN_ID + ".sdPlugin"
ACTION_UUID = PLUGIN_ID + ".fps"
ZIP_NAME = "FPS-Monitor-Plugin.zip"
INSTALLER_NAME = "Install-FPS-Monitor.bat"
INSTALLER_TEMPLATE = TOOLS / "install-release.bat"
PLUGIN_OUT = ROOT / PLUGIN_FOLDER
VERSION = json.loads((SRC / "manifest.json").read_text(encoding="utf-8"))["Version"]
RELEASE_URL = f"https://github.com/MeltdownCore/streamdock-fps-monitor/releases/download/v{VERSION}/{ZIP_NAME}"
FIXED_ZIP_TIME = (2026, 1, 1, 0, 0, 0)
PRESENTMON_SOURCE = ASSETS / "bin" / "PresentMon-2.6.1-x64.exe"
PRESENTMON_LICENSE = ROOT / "LICENSE-PresentMon.txt"
BUILTIN_SOURCE = ASSETS / "bin" / "FpsBuiltin.exe"


def run(cmd, cwd=ROOT):
    print("$ " + " ".join(str(c) for c in cmd))
    subprocess.run([str(c) for c in cmd], cwd=str(cwd), check=True)


def find_bun():
    candidates = []
    if os.environ.get("FREEBUFF_BUN"):
        candidates.append(os.environ["FREEBUFF_BUN"])
    found = shutil.which("bun")
    if found:
        candidates.append(found)
    home = Path.home()
    candidates += [home / ".bun" / "bin" / "bun.exe", home / ".bun" / "bin" / "bun"]
    for candidate in candidates:
        p = Path(candidate)
        if p.exists():
            return str(p)
    raise SystemExit("Bun was not found. Set FREEBUFF_BUN or install Bun to bundle the plugin.")


def ensure_assets(refresh=False):
    ASSETS.mkdir(exist_ok=True)
    needed = [
        ASSETS / "plugin-icon.png", ASSETS / "category-icon.png",
        ASSETS / "action-icon.png", ASSETS / "tile.png",
        PREVIEW / "device-preview.png", PREVIEW / "key-samples.png",
    ]
    if refresh or any(not p.exists() for p in needed):
        run([sys.executable, str(TOOLS / "make_assets.py")])
    missing = [p for p in needed if not p.exists()]
    if missing:
        raise SystemExit("Missing assets after generation: " + ", ".join(str(p) for p in missing))
    if not PRESENTMON_SOURCE.exists():
        raise SystemExit(f"Bundled PresentMon is missing: {PRESENTMON_SOURCE}")
    if not BUILTIN_SOURCE.exists():
        raise SystemExit(f"Built-in monitor helper is missing: {BUILTIN_SOURCE}. Run python tools/build_native.py first.")


def copy_plugin_files():
    if PLUGIN_OUT.exists():
        shutil.rmtree(PLUGIN_OUT)
    (PLUGIN_OUT / "plugin").mkdir(parents=True)
    (PLUGIN_OUT / "propertyInspector").mkdir()
    (PLUGIN_OUT / "static").mkdir()
    (PLUGIN_OUT / "bin").mkdir()
    (PLUGIN_OUT / "licenses").mkdir()

    shutil.copyfile(SRC / "manifest.json", PLUGIN_OUT / "manifest.json")
    for name in ("index.html", "pi.css", "pi.js"):
        shutil.copyfile(SRC / "propertyInspector" / name, PLUGIN_OUT / "propertyInspector" / name)
    for name in ("plugin-icon.png", "category-icon.png", "action-icon.png", "tile.png"):
        shutil.copyfile(ASSETS / name, PLUGIN_OUT / "static" / name)
    shutil.copyfile(PRESENTMON_SOURCE, PLUGIN_OUT / "bin" / "PresentMon.exe")
    shutil.copyfile(BUILTIN_SOURCE, PLUGIN_OUT / "bin" / "FpsBuiltin.exe")
    shutil.copyfile(PRESENTMON_LICENSE, PLUGIN_OUT / "licenses" / "PresentMon-LICENSE.txt")
    shutil.copyfile(ROOT / "LICENSE", PLUGIN_OUT / "licenses" / "FPS-Monitor-LICENSE.txt")
    shutil.copyfile(SRC / "plugin" / "rtss-reader.ps1", PLUGIN_OUT / "plugin" / "rtss-reader.ps1")


def bundle_backend():
    bun = find_bun()
    out_file = PLUGIN_OUT / "plugin" / "index.js"
    run([
        bun, "build", SRC / "plugin" / "index.js",
        "--target=node", "--format=cjs", "--outfile", out_file,
    ])
    if not out_file.exists() or out_file.stat().st_size < 15000:
        raise SystemExit("Bundling did not produce a complete plugin/index.js")
    return out_file


def write_zip_entry(zf, arcname, data=None, is_dir=False):
    info = zipfile.ZipInfo(arcname, date_time=FIXED_ZIP_TIME)
    info.create_system = 0
    if is_dir:
        info.external_attr = (0o40755 << 16) | 0x10
        zf.writestr(info, b"")
    else:
        info.external_attr = 0o644 << 16
        info.compress_type = zipfile.ZIP_DEFLATED
        zf.writestr(info, data)


def make_plugin_zip(zip_path, plugin_dir):
    count = 0
    with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
        entries = [plugin_dir] + sorted(plugin_dir.rglob("*"))
        for path in entries:
            rel = path.relative_to(ROOT).as_posix()
            if path.is_dir():
                write_zip_entry(zf, rel + "/", is_dir=True)
            else:
                parts = path.relative_to(plugin_dir).parts
                if "log" in parts or "__pycache__" in parts or path.name == ".DS_Store":
                    continue
                write_zip_entry(zf, rel, path.read_bytes())
                count += 1
    return count


def make_installer():
    text = INSTALLER_TEMPLATE.read_text(encoding="utf-8")
    text = text.replace("@VERSION@", VERSION).replace("@ZIP_URL@", RELEASE_URL)
    text = text.replace("\r\n", "\n").replace("\n", "\r\n")
    out = RELEASE / INSTALLER_NAME
    out.write_bytes(text.encode("utf-8"))
    return out


def read_json_from_zip(zip_path, name):
    with zipfile.ZipFile(zip_path) as zf:
        return json.loads(zf.read(name).decode("utf-8-sig"))


def validate():
    errors = []

    def check(cond, message):
        if not cond:
            errors.append(message)

    manifest = json.loads((PLUGIN_OUT / "manifest.json").read_text(encoding="utf-8"))
    check(manifest.get("SDKVersion") == 3, "manifest SDKVersion must be 3")
    check(manifest.get("UUID") == PLUGIN_ID, "manifest UUID mismatch")
    check(manifest.get("Version") == VERSION, "manifest Version mismatch")
    package_version = json.loads((ROOT / "package.json").read_text(encoding="utf-8")).get("version")
    check(package_version == VERSION, "package.json version differs from manifest Version")
    check(manifest.get("Name") == "FPS Monitor", "manifest Name mismatch")
    check(manifest.get("Nodejs", {}).get("Version") == "20", "manifest Nodejs.Version must be 20")
    check(manifest.get("OS") == [{"Platform": "windows", "MinimumVersion": "10"}], "manifest OS must be Windows 10+")
    actions = manifest.get("Actions", [])
    check(len(actions) == 1, "manifest must contain exactly one action")
    action = actions[0] if actions else {}
    check(action.get("UUID") == ACTION_UUID, "action UUID mismatch")
    check(action.get("Controllers") == ["Keypad"], "action must target Keypad only")
    check(action.get("PropertyInspectorPath") == "propertyInspector/index.html", "PropertyInspectorPath mismatch")
    for field in ("Icon", "CategoryIcon"):
        check((PLUGIN_OUT / manifest.get(field, "")).exists(), f"missing manifest {field}: {manifest.get(field)}")
    for field in ("CodePath", "CodePathWin"):
        check((PLUGIN_OUT / manifest.get(field, "")).exists(), f"missing {field}: {manifest.get(field)}")
    check((PLUGIN_OUT / action.get("PropertyInspectorPath", "")).exists(), "missing property inspector")
    check((PLUGIN_OUT / action.get("Icon", "")).exists(), "missing action icon")
    check((PLUGIN_OUT / action.get("States", [{}])[0].get("Image", "")).exists(), "missing state image")
    check((PLUGIN_OUT / "plugin" / "rtss-reader.ps1").exists(), "missing plugin/rtss-reader.ps1")

    bundle_text = (PLUGIN_OUT / "plugin" / "index.js").read_text(encoding="utf-8", errors="replace")
    for leak in {str(ROOT), str(SRC), ROOT.as_posix(), SRC.as_posix()}:
        check(leak not in bundle_text, f"bundle contains the build machine path: {leak}")
    for needle in ("com.freebuff.streamdock.fpsmonitor", "FPS Monitor", "rtss-reader.ps1", "PresentMon.exe", "FpsBuiltin.exe", "setImage"):
        check(needle in bundle_text, f"bundle is missing {needle!r}")

    builtin_exe = PLUGIN_OUT / "bin" / "FpsBuiltin.exe"
    check(builtin_exe.exists() and builtin_exe.stat().st_size > 150000, "built-in helper FpsBuiltin.exe is missing or too small")
    if builtin_exe.exists():
        check(builtin_exe.read_bytes()[:2] == b"MZ", "built-in helper FpsBuiltin.exe is not a Windows executable")

    exe = PLUGIN_OUT / "bin" / "PresentMon.exe"
    check(exe.exists() and exe.stat().st_size > 500000, "bundled PresentMon.exe is missing or too small")
    if exe.exists():
        check(exe.read_bytes()[:2] == b"MZ", "bundled PresentMon.exe is not a Windows executable")
    check((PLUGIN_OUT / "licenses" / "PresentMon-LICENSE.txt").exists(), "PresentMon licence notice missing")

    zip_path = RELEASE / ZIP_NAME
    check(zip_path.exists(), "release ZIP missing")
    if zip_path.exists():
        with zipfile.ZipFile(zip_path) as zf:
            bad = zf.testzip()
            check(bad is None, f"release ZIP is corrupt at {bad}")
            names = zf.namelist()
            check(all(n == PLUGIN_FOLDER + "/" or n.startswith(PLUGIN_FOLDER + "/") for n in names),
                  "release ZIP contains files outside the plugin folder")
            for required in (
                f"{PLUGIN_FOLDER}/manifest.json",
                f"{PLUGIN_FOLDER}/plugin/index.js",
                f"{PLUGIN_FOLDER}/plugin/rtss-reader.ps1",
                f"{PLUGIN_FOLDER}/bin/PresentMon.exe",
                f"{PLUGIN_FOLDER}/propertyInspector/index.html",
                f"{PLUGIN_FOLDER}/propertyInspector/pi.js",
                f"{PLUGIN_FOLDER}/static/plugin-icon.png",
            ):
                check(required in names, f"release ZIP lacks {required}")
            check(not any("/log/" in n for n in names), "release ZIP must not include log files")
            check(not any(n.endswith("index.js.map") for n in names), "release ZIP must not include source maps")
            if f"{PLUGIN_FOLDER}/manifest.json" in names:
                zmanifest = read_json_from_zip(zip_path, f"{PLUGIN_FOLDER}/manifest.json")
                check(zmanifest.get("Version") == VERSION, "ZIP manifest version mismatch")

    installer_path = RELEASE / INSTALLER_NAME
    check(installer_path.exists(), "release installer missing")
    if installer_path.exists():
        installer = installer_path.read_text(encoding="utf-8")
        check(installer.startswith("@echo off"), "installer must start with @echo off")
        check(f"FM_VERSION={VERSION}" in installer, "installer version mismatch")
        check(f"FM_ZIP_URL={RELEASE_URL}" in installer, "installer download URL mismatch")
        check("@VERSION@" not in installer and "@ZIP_URL@" not in installer, "installer has unreplaced placeholders")
        check('findstr /I /C:"Stream Controller.exe"' in installer, "installer running-app check missing")
        check("Run as administrator" in installer, "installer does not explain the admin requirement")
        check("Enable shared memory support" in installer, "installer does not explain RTSS shared memory")
        check("bin\\PresentMon.exe" in installer, "installer does not check the bundled PresentMon")
        check("com.freebuff.streamdock.fpsmonitor.sdPlugin" in installer, "installer plugin folder mismatch")
    root_installer = (ROOT / "install.bat").read_text(encoding="utf-8", errors="replace")
    check(f"FM_VERSION={VERSION}" in root_installer, "install.bat version mismatch")
    check("release\\FPS-Monitor-Plugin.zip" in root_installer, "install.bat ZIP path mismatch")
    check('findstr /I /C:"Stream Controller.exe"' in root_installer, "install.bat running-app check missing")
    check("bin\\PresentMon.exe" in root_installer, "install.bat does not check the bundled PresentMon")

    check((PREVIEW / "device-preview.png").exists(), "preview/device-preview.png missing")
    check((PREVIEW / "key-samples.png").exists(), "preview/key-samples.png missing")

    if errors:
        print("Validation failed:")
        for e in errors:
            print("  - " + e)
        raise SystemExit(1)
    print("Validation passed.")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--refresh-assets", action="store_true")
    args = parser.parse_args()

    PREVIEW.mkdir(exist_ok=True)
    RELEASE.mkdir(exist_ok=True)

    ensure_assets(refresh=args.refresh_assets)
    copy_plugin_files()
    bundle_backend()

    zip_path = RELEASE / ZIP_NAME
    file_count = make_plugin_zip(zip_path, PLUGIN_OUT)
    installer_path = make_installer()
    print(f"Packaged {file_count} files into release/{ZIP_NAME} and wrote release/{INSTALLER_NAME}")

    validate()
    print("")
    print("Build complete:")
    for p in (installer_path, zip_path):
        print(f"  {p.relative_to(ROOT)}  ({p.stat().st_size / 1024:.1f} KB)")
    for name in ("device-preview.png", "key-samples.png"):
        p = PREVIEW / name
        if p.exists():
            print(f"  {p.relative_to(ROOT)}  ({p.stat().st_size / 1024:.1f} KB)")


if __name__ == "__main__":
    main()
