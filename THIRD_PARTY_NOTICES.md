# Third-party notices

FPS Monitor is free software under the MIT License (see `LICENSE`).

## Intel PresentMon

This plugin bundles `PresentMon-2.6.1-x64.exe` (installed as
`bin/PresentMon.exe`) from the Intel PresentMon project:

- Project: https://github.com/GameTechDev/PresentMon
- Version: 2.6.1 (release asset `PresentMon-2.6.1-x64.exe`)
- License: MIT, Copyright (C) 2017-2024 Intel Corporation

The full licence text is included in the plugin as
`licenses/PresentMon-LICENSE.txt`.

PresentMon is used only as a separate console program that the plugin starts
and reads CSV frame data from. The plugin does not link against PresentMon
libraries and is not affiliated with or endorsed by Intel Corporation.

## RivaTuner Statistics Server (RTSS)

The plugin can read FPS from RTSS shared memory (`RTSSSharedMemoryV2`). No RTSS
code, DLL or installer is included or redistributed. The reader is an
independent implementation of the publicly documented shared-memory layout.
RivaTuner Statistics Server is a product of its respective owners (Guru3D /
Unwinder). The plugin is not affiliated with or endorsed by them.

## Stream Dock / Stream Controller

Stream Dock and Stream Controller are products of their respective owners
(Mirabox, HotSpot and Soomfon). The plugin is not affiliated with or endorsed
by them.
