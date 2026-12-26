# FPS Monitor — live FPS and graph in one key

A free Stream Dock / Stream Controller plugin that shows **live FPS, the game process name and a rolling FPS graph in one deck key**. It is made for the Soomfon Stream Controller **XF-CN001_2E0B Black** (15-key Stream Dock) and the Stream Controller app, and works with any other Stream Dock keypad.

You only need **one key**. The other 14 keys keep your own actions. Press the key to switch the graph between 15, 30 and 60 seconds. After a capture error, press the key to retry.

![Key face samples](preview/key-samples.png)

![One FPS key on the 15-key deck](preview/device-preview.png)

## Features

- **One key, number plus graph**: a large FPS number (up to 68 px for 1–2 digits, 58 px for 3 digits), game process name and source badge in one compact header row, and a tall history graph (128 × 52 in the 144 × 144 design space) with a scale label. All drawn as an SVG key face at the size the app reports.
- **Three FPS sources**:
  - **Built-in (screen)** — ships with the plugin. A small native helper counts frames shown on the screen with the Windows Desktop Duplication API. It needs **no administrator rights**, no RTSS and no extra download, and it works with Roblox.
  - **RivaTuner Statistics Server (RTSS)** shared memory. Works without administrator rights. RTSS must be running with *Enable shared memory support* on.
  - **Intel PresentMon 2.6.1**, bundled with the plugin. Reads true game frame times for any DirectX/OpenGL/Vulkan game. PresentMon needs Stream Controller to run as administrator, or your user in the Windows *Performance Log Users* group.
  - **Auto (default)**: use RTSS when it has frames for the game; otherwise use PresentMon when it runs; otherwise use the built-in screen monitor. So Auto needs no setup and no admin rights, and gets the more accurate source when one is available.
- **Automatic game selection**: follows the app in front and ignores desktop shells, web-view helpers, browsers and overlays (`dwm.exe`, `explorer.exe`, `CefViewWing.exe`, `steamwebhelper.exe`, Chrome, Edge, Opera, Stream Controller, OBS, Wallpaper Engine, etc.). You can type a process name to follow one game only.
- **Graph display options**: 15/30/60 second window, filled area / line / bars, six colours, fixed or automatic FPS scale, and a low FPS warning colour below a threshold you choose.
- **1% low and frame time** in the settings panel (PresentMon and built-in sources).
- **Key press**: cycles the graph time 15 → 30 → 60 seconds. In an error state (ADMIN, NO PM, RTSS OFF, ERROR) it retries the capture and flashes OK or an alert.
- **Clear states on the key**: `ADMIN` (PresentMon needs admin), `NO PM` (PresentMon missing), `RTSS` (RTSS not running), `ERROR`, `Waiting for game`, `Starting capture`.
- **Free and local**: no account, no cloud, no tracking. The plugin talks only to Stream Controller on `127.0.0.1` and does not hook or touch any game process.

## Requirements

| Item | Requirement |
| --- | --- |
| Device | Soomfon Stream Controller XF-CN001_2E0B Black, or another Stream Dock keypad |
| App | Stream Controller 3.10.188.226 or newer (Windows 10/11) with SDK 3 / Node.js 20 plugin support |
| OS | Windows 10 or 11 |
| FPS source | **Built-in monitor** (included, no admin), or RTSS with shared memory support, or Stream Controller running as administrator for PresentMon |

## Install

> Quit Stream Controller completely before installing, including its tray icon. The plugin list and code are read only when the app starts.

### Option A — release installer (recommended)

1. On the [latest release](https://github.com/MeltdownCore/streamdock-fps-monitor/releases/latest), download **`Install-FPS-Monitor.bat`** and double-click it. It downloads the pinned `FPS-Monitor-Plugin.zip` for its version, or uses a `FPS-Monitor-Plugin.zip` placed next to it.
2. When the installer says Stream Controller is running, quit the app fully and press any key in the installer window.
3. The installer replaces `%APPDATA%\HotSpot\StreamDock\plugins\com.freebuff.streamdock.fpsmonitor.sdPlugin` and checks that `manifest.json`, `plugin\index.js`, `bin\PresentMon.exe` and `bin\FpsBuiltin.exe` are in place.
4. Start Stream Controller again.

### Option B — installer in this repository

1. Quit Stream Controller completely.
2. Double-click **`install.bat`** in the project folder. It installs the built plugin from `release\FPS-Monitor-Plugin.zip` into the plugins folder above.
3. Start Stream Controller again.

### Option C — manual install

1. Quit Stream Controller completely.
2. Extract `release/FPS-Monitor-Plugin.zip` (or the release download `FPS-Monitor-Plugin.zip`) into the plugins folder:
   - Windows: `%APPDATA%\HotSpot\StreamDock\plugins\`
   - The result must be a folder named `com.freebuff.streamdock.fpsmonitor.sdPlugin` that contains `manifest.json`, `plugin\`, `bin\PresentMon.exe`, `bin\FpsBuiltin.exe`, `propertyInspector\` and `static\`.
3. Start Stream Controller again.

After installing, open the **FPS Monitor** category in the action list and drag **FPS Graph** onto one key.

## Use it

1. Start a game and keep its window in front.
   - **No setup (Auto + Built-in)**: just start the game. The built-in monitor counts screen frames and needs no admin rights. This is the simplest choice, and it works with Roblox.
   - **With RTSS**: start RivaTuner Statistics Server and turn on *Enable shared memory support* in its settings. No admin rights are needed. RTSS hooks the game and the key shows its FPS.
   - **With PresentMon**: right-click the Stream Controller shortcut and choose **Run as administrator**, then start the app. The key shows `ADMIN` if the source is PresentMon and the app is not elevated. Alternatively add your Windows user to the local group **Performance Log Users** (run `lusrmgr.msc` as administrator, add your user to the group, sign out and back in).
   - **Roblox**: Roblox blocks RTSS hooks. RTSS only reports `CefViewWing.exe` (the Roblox web-view helper, about 3 FPS), and the plugin ignores it. With **Auto**, the plugin uses PresentMon when Stream Controller runs as administrator (true game FPS), and the built-in screen monitor otherwise (no admin needed). You can also set **FPS source** to **Built-in**.
2. The key shows the FPS number, the game process name and a graph of one sample per second.
3. **Press the key** to cycle the graph time 15 → 30 → 60 seconds. In an error state the press retries capture.
4. Click the key in Stream Controller to open the settings panel:
   - **FPS source**: Auto (best available), Built-in (screen), RivaTuner (RTSS), or PresentMon.
   - **Graph time**: 15, 30 or 60 seconds.
   - **Graph style**: filled area, line or bars.
   - **Colour**: mint, cyan, amber, violet, rose or white.
   - **FPS scale**: auto, or fixed at 60, 90, 120, 144, 165, 240 or 360.
   - **Low FPS colour below**: below this FPS the number and graph turn red. Set `0` to turn the warning colour off.
   - **Process name**: empty for automatic game selection, or a process name such as `cs2.exe` or `RobloxPlayerBeta.exe`.
   - **PresentMon path**: optional path to another PresentMon console executable. Leave empty to use the bundled copy.
   - The panel also shows live FPS, 1% low, frame time, a live sparkline, the current source and a help message for each state, with **Retry capture**, **Get PresentMon** and **Get RTSS** buttons.

All settings are saved per key in Stream Controller.

## How the FPS is measured

- **Built-in source**: the bundled `bin\FpsBuiltin.exe` (native C++ helper, source in `native/FpsBuiltin.cpp`) uses the Windows DXGI Desktop Duplication API. It reads new frames that reach the screen of the foreground window's monitor, ignores pointer-only updates, and prints a sample every 500 ms: FPS over the last second, average frame interval, the 1% low (99th percentile frame interval over 10 s), and the foreground process name. FPS is the count of new screen frames in the last second; 1% low is `1 / worst frame interval`. It does not hook, inject into or read the game process, so it needs no admin rights and works with Roblox.
  - **It measures displayed frames.** The value cannot go above what the screen shows at once, other visible animations or videos can raise it, and it needs the game in front. Exclusive fullscreen may make screen capture unavailable; use windowed or borderless mode. Use RTSS or PresentMon for true game frame times when you can.
- **PresentMon source**: the plugin starts the bundled PresentMon with
  `--output_stdout --no_console_stats --v1_metrics --session_name FreebuffFpsMonitor --stop_existing_session`, reads the CSV frame rows for each app from stdout, and counts frames that arrive in the last second. The 1% low is taken from the 99th percentile frame time (`msBetweenPresents`) over the last 10 seconds. PresentMon runs only while at least one FPS Graph key is on the deck.
- **RTSS source**: a small PowerShell helper (`plugin/rtss-reader.ps1`) opens `RTSSSharedMemoryV2` every 500 ms, reads the frame window (`dwTime0`, `dwTime1`, `dwFrames`) of every hooked app and prints JSON. FPS is `1000 × dwFrames / (dwTime1 − dwTime0)`. RTSS does not provide a 1% low value, so that field shows `—`. The helper also runs in the other modes and reports the process of the window in front (`foreground`).
- **History**: one sample per second, up to 60 seconds, drawn right-aligned on the key. Missing seconds are gaps. When no game is active the sample is 0.

## Automatic game selection

With **Process name** empty, the plugin follows the app in front: if the window in front is a real app and the source has frames for it, that app is shown. If the app in front has no frames in that source (for example RTSS cannot hook Roblox), the busiest usable app is shown. The plugin ignores desktop shells, web-view helpers, browsers, overlays and crash handlers that also present frames: `dwm.exe`, `explorer.exe`, `CefViewWing.exe`, `steamwebhelper.exe`, Chrome, Edge, Firefox, Opera, `PresentMon.exe`, `Stream Controller.exe`, OBS, Wallpaper Engine, NVIDIA overlay, Game Bar, Search, etc.

**Auto source order**:
1. **RTSS** when it has a usable app, or when no real app is in front (desktop idle).
2. **PresentMon** when the app in front has no usable RTSS frames (Roblox) and PresentMon runs (Stream Controller as administrator).
3. **Built-in screen monitor** otherwise. This is the fallback when PresentMon needs admin or is missing, so Roblox still shows FPS without admin rights.

If the wrong app is picked (for example a launcher or a browser video), type the game's process name in the settings panel. You can find it in Task Manager under the **Details** tab. Examples: `RobloxPlayerBeta.exe`, `cs2.exe`. The built-in monitor can only show the app in front.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| Key shows `ADMIN` | The source is **PresentMon** and Stream Controller is not elevated. Quit Stream Controller, start it with **Run as administrator**, then press Retry capture (or the key). Or set **FPS source** to **Auto** / **Built-in** to use the built-in monitor without admin rights. |
| Key shows `NO PM` | The bundled `bin\PresentMon.exe` is missing or the custom path is wrong. Reinstall the plugin, clear **PresentMon path**, or download PresentMon and point to it. With **Auto** the built-in monitor takes over when PresentMon is missing. |
| Key shows `RTSS` | Source is set to RTSS but shared memory is not readable. Start RTSS and turn on *Enable shared memory support*, or change **FPS source** to Auto / Built-in / PresentMon. |
| Key shows `Waiting for game` | Capture is running but no fresh game frames arrived. Start or focus the game. Browsers and desktop windows are ignored. If RTSS does not hook the game (for example Roblox), set **FPS source** to Auto or Built-in. |
| Key shows `ERROR` | PresentMon stopped, or the built-in monitor cannot read the screen. Press Retry capture or the key; check `plugin\log\plugin.log` in the installed plugin folder. For the built-in monitor use windowed or borderless mode, and make sure no other screen-capture app holds the display. PresentMon retries automatically after 5 s, 10 s, 20 s and 30 s while a key is visible. |
| Built-in FPS is higher or lower than the game counter | The built-in monitor counts frames shown on screen. It cannot go above the monitor refresh rate, and other visible animations can raise it. Keep the game in front and full-screen (windowed or borderless). Use PresentMon or RTSS for true game frame times. |
| PresentMon FPS number is lower than the in-game counter | With PresentMon, FPS is the count of presents in the last second, rounded; it can be one frame lower than the game's own counter. Check that the correct game is selected in the status panel. |
| Settings panel is empty or offline | Close and reopen the panel. If it stays offline, restart Stream Controller. |
| Nothing appears after install | Confirm the folder is named `com.freebuff.streamdock.fpsmonitor.sdPlugin` and sits directly inside `plugins`. Quit Stream Controller fully and reopen it. |

Plugin log: `plugin\log\plugin.log` inside the installed plugin folder (rotates at 2 MB).

## Files and building

```text
fps-monitor/
├─ src/
│  ├─ manifest.json                  Plugin manifest (SDK 3, Node.js 20, Windows 10+)
│  ├─ plugin/
│  │  ├─ index.js                    Backend: WebSocket host, providers, key rendering, PI messages
│  │  ├─ fps-engine.js               Frame statistics, game selection, 1% low, history, settings, CSV parser
│  │  ├─ render.js                   SVG Tiny 1.2 key face renderer
│  │  ├─ builtin.js                  Built-in monitor helper process runner
│  │  ├─ presentmon.js               PresentMon lookup, launch and error classification
│  │  ├─ rtss.js                     RTSS helper process runner
│  │  ├─ rtss-reader.ps1             RTSS shared memory and foreground window reader (PowerShell)
│  │  └─ ws-client.js                Dependency-free WebSocket client
│  └─ propertyInspector/             Settings panel (index.html, pi.css, pi.js)
├─ native/
│  └─ FpsBuiltin.cpp                 Built-in FPS monitor helper source (C++, DXGI Desktop Duplication)
├─ assets/                           Generated icons, default tile, bundled PresentMon and FpsBuiltin.exe
├─ tools/
│  ├─ make_assets.py                 Draws icons, default tile and README previews (Pillow)
│  ├─ build_native.py                Compiles native/FpsBuiltin.cpp to assets/bin/FpsBuiltin.exe (MinGW-w64 g++)
│  ├─ build.py                       Bundles, packages, validates, writes installer and ZIP
│  ├─ install-release.bat            Template for the release installer
│  └─ selftest.js                    Unit checks + mock Stream Controller host integration tests
├─ preview/                          README preview images
├─ release/
│  ├─ FPS-Monitor-Plugin.zip         Installable plugin ZIP (one .sdPlugin folder inside)
│  └─ Install-FPS-Monitor.bat        Windows one-step installer (downloads the pinned ZIP)
├─ com.freebuff.streamdock.fpsmonitor.sdPlugin/   Built plugin folder (ready to copy)
├─ install.bat                       Local installer for this repository
├─ LICENSE, LICENSE-PresentMon.txt, THIRD_PARTY_NOTICES.md
└─ README.md
```

Build from the project folder:

```bash
python tools/build_native.py       # optional: rebuild FpsBuiltin.exe (MinGW-w64 g++; assets/bin/FpsBuiltin.exe is already included)
python tools/build.py              # bundle, zip, installer, validation (existing assets)
python tools/build.py --refresh-assets   # redraw icons and previews first
node tools/selftest.js             # 178 checks: units, helpers, mock host integration
```

Requirements for building only: Bun (bundles the backend into one file) and Python 3.10+ with Pillow; MinGW-w64 g++ only to rebuild the native helper. End users need none of these: the built plugin is self-contained and uses the Node.js 20 runtime inside Stream Controller.

The bundled `assets/bin/PresentMon-2.6.1-x64.exe` is the official Intel PresentMon 2.6.1 console application (MIT). To update it, replace that file and rebuild. `assets/bin/FpsBuiltin.exe` is built from `native/FpsBuiltin.cpp` in this repository (MIT).

## Verification status

Checked for version 1.2.0:

- `python tools/build.py`: validation passed. Manifest fields, icons, property inspector, bundled PresentMon (MZ header, 980 KB), built-in helper `FpsBuiltin.exe` (MZ header, about 269 KB), RTSS helper, licence files, release ZIP layout (one wrapper folder, no logs, no source maps), installer markers and preview images were checked. The bundle contains no build-machine path.
- `node tools/selftest.js`: **178 checks passed**:
  - Settings normalisation (including the `builtin` source), process name handling, FPS formatting, excluded web-view helpers and browsers.
  - PresentMon CSV header/row parsing (including quoted names), UTF-16LE stderr decoding, admin and missing-file error detection.
  - FPS engine: frame-arrival FPS, frame time, 1% low, game selection over `dwm.exe` and `CefViewWing.exe`, explicit process filter, history cap, right-aligned series with gaps, auto scale, warning colour.
  - SVG renderer: FPS number, larger font size for the number (58 px for 3 digits), compact header with process name and badge, larger graph geometry, area/line/bars styles, warning colour, waiting/ADMIN/NO PM states, payload dimensions, XML escaping, Tiny 1.2 subset only, URL encoding. `preview/key-samples.png` and `preview/device-preview.png` were regenerated with the new layout and viewed.
  - RTSS PowerShell helper: compiles, opens `RTSSSharedMemoryV2`, reads the foreground window process, prints valid JSON status, app lists and `foreground`.
  - Built-in helper: `FpsBuiltin.exe` exists, is a Windows executable, runs with `--duration`, prints a valid status, frame samples with numeric FPS and frame time, a foreground process and a low1 value or null.
  - Mock Stream Controller host (local WebSocket server) with the built plugin copied to a temp folder:
    - Auto falls back from missing RTSS to the fake PresentMon stream, shows a live ~120 FPS face for `cs2.exe`, draws the graph, reports status, cycles span 30→60→15 on key press, saves panel settings, clamps low FPS, opens only allowed URLs, stops capture when the key is removed, writes the log inside the copied plugin folder.
    - RTSS-ok path: Auto selects RTSS without starting PresentMon, shows ~75 FPS for `cs2.exe`, ignores `explorer.exe`, reports `provider: rtss`.
    - Roblox on Auto: RTSS readable with only `CefViewWing.exe` plus foreground `RobloxPlayerBeta.exe` makes Auto choose PresentMon when it runs; the fake PresentMon stream has `CefViewWing.exe` at a higher frame rate, but the key shows `RobloxPlayerBeta` at ~120 FPS with the PM badge and never `CefViewWing.exe`.
    - Roblox without admin: with PresentMon reporting `needs_admin`, Auto falls back to the built-in monitor; the key shows `RobloxPlayerBeta` at ~118 FPS with the `BUILTIN` badge, not `CefViewWing.exe` and not `ADMIN`; status reports `provider: builtin`, `sourceLabel: Built-in`, and the built-in 1% low.
    - Explicit Built-in source: key shows the built-in face without starting PresentMon; PresentMon frame time and 1% low are passed through.
    - Explicit PresentMon source: admin error gives state `needs_admin`, `ADMIN` key face, UTF-16 stderr detail, key press retries and flashes an alert.
    - Missing PresentMon: state `no_presentmon`, `NO PM` key face.
    - PresentMon lookup order: bundled exe, environment override, custom path.
- Real-machine checks on this PC (2560×1440 display at 165 Hz, Roblox running, Windows 11):
  - Version 1.2.0 was installed into `%APPDATA%\HotSpot\StreamDock\plugins\com.freebuff.streamdock.fpsmonitor.sdPlugin` and loaded by the real Stream Controller app (profile *Windows Controller*). The plugin log shows `Starting FPS Monitor 1.2.0`, `Built-in monitor bundled: true`, and `Built-in monitor: ok`; `FpsBuiltin.exe` was running with Roblox in front. PresentMon reported `needs_admin` and the built-in monitor took over. The FPS key in that profile uses **source: auto** (changed from the old *presentmon* setting).
  - The built-in helper `FpsBuiltin.exe` was run for 2.5 s with Roblox in front: status `ok`, samples around **180 FPS**, frame time about 5.5 ms, 1% low about 110 FPS, foreground `robloxplayerbeta.exe`, output `\\.\DISPLAY1`.
  - The bundled PresentMon 2.6.1 was run once with administrator rights for 4 s in the same session: real CSV rows showed `RobloxPlayerBeta.exe` at about **173 FPS** (plus `CefViewWing.exe`, `dwm.exe`, `Freebuff.exe`, `Voicemod.exe`). The built-in value agrees closely with PresentMon for Roblox.
  - Real RTSS shared memory (read by the helper) listed only `CefViewWing.exe` at about 2.9 FPS, and the helper reported foreground `RobloxPlayerBeta.exe`. This confirms why RTSS cannot be used for Roblox.
  - PresentMon without elevation prints *PresentMon requires elevated privilege* and exits with code 6; the plugin classifies that output as `needs_admin`.

Not checked here:

- The rendered **physical key face** and the settings panel were not viewed by the agent in this check; no physical key press was tested. The key face was checked with the SVG tests and the regenerated preview images, and the real app run above confirms the plugin loads and the built-in capture runs.
- The built-in monitor was not tested with other games, exclusive fullscreen mode, multiple monitors in active use, HDR, or while another screen-capture app (for example OBS or Discord) holds the display.
- The full live path with **Stream Controller running as administrator** (elevated Stream Controller -> new plugin -> Auto switches to PresentMon -> key shows Roblox FPS) was not observed in the real app.

If the key shows an error state after install, first read the state hint in the settings panel and `plugin\log\plugin.log` in the installed plugin folder. If the graph looks wrong or the wrong game is picked, share the log, the state text and the process name you expect.

## Notes

- This is a community plugin, not affiliated with or endorsed by Intel, RivaTuner/Guru3D, Soomfon, Mirabox or HotSpot.
- The plugin is free to use, change and share under the MIT License. See `THIRD_PARTY_NOTICES.md` for PresentMon and RTSS notices. The built-in helper (`native/FpsBuiltin.cpp`) is original code under the same MIT License.
- Test hooks (for the self-test only, never needed by users): `FPSMON_FAKE_PRESENTMON` (path to a fake PresentMon script), `FPSMON_RTSS_READER` (path to a fake RTSS reader script), `FPSMON_FAKE_BUILTIN` (path to a fake built-in monitor script), `FPSMON_BUILTIN_PATH` (override the built-in helper executable), `FPSMON_PRESENTMON_PATH` (override the PresentMon executable), `FPSMON_PLUGIN_ROOT` (override the plugin folder), `FPSMON_POWERSHELL` (override the PowerShell executable).
