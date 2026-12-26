# FPS Monitor 1.0.0

First release of **FPS Monitor** — a free Stream Dock / Stream Controller plugin that shows live FPS, the game process name and a rolling FPS graph in one deck key.

Made for the Soomfon Stream Controller XF-CN001_2E0B Black (15-key Stream Dock) and the Stream Controller app. One key is enough; the other keys keep your own actions.

## Highlights

- **One key**: big FPS number, process name, source badge and a history graph, drawn as an SVG key face.
- **Two FPS sources**:
  - RivaTuner Statistics Server (RTSS) shared memory — no administrator rights needed.
  - Bundled Intel PresentMon 2.6.1 console app — no RTSS needed; Stream Controller must run as administrator (or your user must be in the Windows *Performance Log Users* group).
  - **Auto** default: RTSS when readable, otherwise PresentMon.
- **Automatic game selection**, or type a process name to follow one game.
- **Graph options**: 15/30/60 second window, area/line/bars, six colours, fixed or automatic scale, low FPS warning colour.
- **Settings panel** with live FPS, 1% low, frame time, sparkline and clear help for each error state.
- **Key press**: cycles the graph time 15 → 30 → 60 seconds; retries capture in an error state.
- **Clear states on the key**: `ADMIN`, `NO PM`, `RTSS`, `ERROR`, `Waiting for game`, `Starting capture`.

## Install

1. Quit Stream Controller completely, including the tray icon.
2. Download **`Install-FPS-Monitor.bat`** from this release and double-click it. It downloads `FPS-Monitor-Plugin.zip` for this version (or uses a local copy next to it), checks the version and installs the plugin into `%APPDATA%\HotSpot\StreamDock\plugins\com.freebuff.streamdock.fpsmonitor.sdPlugin`.
3. Start Stream Controller again.
4. Drag **FPS Graph** from the **FPS Monitor** category onto one key.

Manual install: extract `FPS-Monitor-Plugin.zip` into `%APPDATA%\HotSpot\StreamDock\plugins\` and restart Stream Controller.

> **PresentMon needs administrator rights.** If the key shows `ADMIN`, quit Stream Controller, start it with **Run as administrator**, then press Retry capture (or the key). Or start RTSS with *Enable shared memory support* and keep the source on Auto.

## Files

- `FPS-Monitor-Plugin.zip` — installable plugin (extract into the plugins folder).
- `Install-FPS-Monitor.bat` — Windows one-step installer.

## Notes and verification

- Build validation passed; `node tools/selftest.js` passed **144 checks** (units, RTSS PowerShell helper smoke test, mock Stream Controller host with fake PresentMon and fake RTSS streams).
- The bundled PresentMon 2.6.1 console binary was run without elevation here and correctly reported the administrator requirement; the plugin classifies it as `ADMIN`.
- **Not tested in the real Stream Controller app or on physical hardware**, and RTSS was not installed here, so live RTSS shared memory and a real elevated PresentMon game capture were not observed. See the README for details.
- Windows 10/11 only. Free under the MIT License. Not affiliated with Intel, RivaTuner/Guru3D, Soomfon, Mirabox or HotSpot.
