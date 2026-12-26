// FpsBuiltin - built-in FPS monitor helper for the FPS Monitor Stream Dock plugin.
//
// Counts frames that reach the screen with the Windows DXGI Desktop Duplication
// API. It does not touch the game process, so it needs no administrator rights
// and works with games that block RTSS or overlay hooks (for example Roblox).
// It measures presented (displayed) frames, so the value is limited by the
// monitor refresh rate.
//
// Build (MinGW-w64):
//   g++ -O2 -std=c++17 -static -static-libgcc -static-libstdc++ -o FpsBuiltin.exe FpsBuiltin.cpp -ld3d11 -ldxgi -luser32 -lwinmm
//
// Output: one JSON line per 500 ms on stdout.
//   {"type":"status","status":"ok"|"error","message":"..."}
//   {"type":"sample","fps":119.6,"frameTimeMs":8.36,"low1":92.1,"foreground":"robloxplayerbeta.exe","output":"\\\\.\\DISPLAY1"}

#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <d3d11.h>
#include <dxgi1_2.h>
#include <mmsystem.h>

#include <algorithm>
#include <string>
#include <vector>
#include <cstdio>
#include <cstdlib>
#include <cmath>

static double nowSec() {
  static LARGE_INTEGER freq = [] { LARGE_INTEGER f; QueryPerformanceFrequency(&f); return f; }();
  LARGE_INTEGER t;
  QueryPerformanceCounter(&t);
  return static_cast<double>(t.QuadPart) / static_cast<double>(freq.QuadPart);
}

static std::string jsonEscape(const std::string& s) {
  std::string out;
  for (char c : s) {
    if (c == '"' || c == '\\') { out.push_back('\\'); out.push_back(c); }
    else if (c == '\n') out += "\\n";
    else if (c == '\r') out += "\\r";
    else if (static_cast<unsigned char>(c) < 0x20) out.push_back(' ');
    else out.push_back(c);
  }
  return out;
}

static std::string wideToUtf8(const wchar_t* w) {
  if (!w || !*w) return "";
  int n = WideCharToMultiByte(CP_UTF8, 0, w, -1, nullptr, 0, nullptr, nullptr);
  if (n <= 1) return "";
  std::string s(static_cast<size_t>(n - 1), '\0');
  WideCharToMultiByte(CP_UTF8, 0, w, -1, &s[0], n - 1, nullptr, nullptr);
  return s;
}

static std::string lowerAscii(std::string s) {
  for (char& c : s) if (c >= 'A' && c <= 'Z') c = static_cast<char>(c - 'A' + 'a');
  return s;
}

static std::string foregroundProcess() {
  HWND hwnd = GetForegroundWindow();
  if (!hwnd) return "";
  DWORD pid = 0;
  GetWindowThreadProcessId(hwnd, &pid);
  if (!pid) return "";
  HANDLE h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
  if (!h) return "";
  wchar_t path[1024];
  DWORD len = 1024;
  std::string name;
  if (QueryFullProcessImageNameW(h, 0, path, &len)) {
    std::wstring full(path, len);
    size_t pos = full.find_last_of(L"\\/");
    std::wstring base = pos == std::wstring::npos ? full : full.substr(pos + 1);
    name = lowerAscii(wideToUtf8(base.c_str()));
  }
  CloseHandle(h);
  return name;
}

struct Output {
  IDXGIOutputDuplication* dup = nullptr;
  IDXGIOutput* output = nullptr;
  RECT bounds = {0, 0, 0, 0};
  bool primary = false;
  std::vector<double> frameTimes; // frame arrival times (seconds), newest last
  bool lost = false;
  double lastRetry = 0;
  std::string deviceName;
};

struct Device {
  ID3D11Device* dev = nullptr;
  ID3D11DeviceContext* ctx = nullptr;
  IDXGIAdapter1* adapter = nullptr;
  std::vector<Output> outputs;
};

static bool duplicateOutput(Device& d, IDXGIOutput* out, Output& o) {
  IDXGIOutput1* out1 = nullptr;
  if (FAILED(out->QueryInterface(IID_PPV_ARGS(&out1))) || !out1) return false;
  IDXGIOutputDuplication* dup = nullptr;
  HRESULT hr = out1->DuplicateOutput(d.dev, &dup);
  out1->Release();
  if (FAILED(hr) || !dup) return false;
  o.dup = dup;
  return true;
}

static void releaseOutput(Output& o) {
  if (o.dup) { o.dup->Release(); o.dup = nullptr; }
  if (o.output) { o.output->Release(); o.output = nullptr; }
}

static bool initAll(std::vector<Device>& devices, std::string& err) {
  IDXGIFactory1* factory = nullptr;
  HRESULT hr = CreateDXGIFactory1(IID_PPV_ARGS(&factory));
  if (FAILED(hr) || !factory) { err = "DXGI is not available."; return false; }

  RECT primaryRect = {0, 0, 0, 0};
  POINT origin = {0, 0};
  HMONITOR ph = MonitorFromPoint(origin, MONITOR_DEFAULTTOPRIMARY);
  MONITORINFO pmi;
  pmi.cbSize = sizeof(pmi);
  if (GetMonitorInfoW(ph, &pmi)) primaryRect = pmi.rcMonitor;

  IDXGIAdapter1* adapter = nullptr;
  for (UINT ai = 0; factory->EnumAdapters1(ai, &adapter) != DXGI_ERROR_NOT_FOUND; ai++) {
    IDXGIOutput* probe = nullptr;
    bool hasOutputs = adapter->EnumOutputs(0, &probe) == S_OK;
    if (probe) probe->Release();
    if (!hasOutputs) { adapter->Release(); adapter = nullptr; continue; }

    Device d;
    D3D_FEATURE_LEVEL fl;
    hr = D3D11CreateDevice(adapter, D3D_DRIVER_TYPE_UNKNOWN, nullptr, 0, nullptr, 0,
                           D3D11_SDK_VERSION, &d.dev, &fl, &d.ctx);
    if (FAILED(hr) || !d.dev) { adapter->Release(); adapter = nullptr; continue; }
    d.adapter = adapter;
    adapter = nullptr;

    IDXGIOutput* out = nullptr;
    for (UINT oi = 0; d.adapter->EnumOutputs(oi, &out) != DXGI_ERROR_NOT_FOUND; oi++) {
      DXGI_OUTPUT_DESC desc;
      if (SUCCEEDED(out->GetDesc(&desc)) && desc.AttachedToDesktop) {
        Output o;
        o.output = out;
        o.bounds = desc.DesktopCoordinates;
        o.deviceName = wideToUtf8(desc.DeviceName);
        o.primary = EqualRect(&o.bounds, &primaryRect) != 0;
        d.outputs.push_back(o);
      } else {
        out->Release();
      }
      out = nullptr;
    }
    if (!d.outputs.empty()) devices.push_back(d);
    else {
      if (d.ctx) d.ctx->Release();
      if (d.dev) d.dev->Release();
      if (d.adapter) d.adapter->Release();
    }
  }
  factory->Release();
  if (devices.empty()) { err = "No display output was found."; return false; }

  int ok = 0;
  for (Device& d : devices) {
    for (Output& o : d.outputs) {
      if (duplicateOutput(d, o.output, o)) ok++;
      else o.lost = true;
    }
  }
  if (ok == 0) { err = "The screen cannot be read with Desktop Duplication."; return false; }
  return true;
}

static Output* pickOutput(std::vector<Device>& devices, const RECT& fgMonitor, bool haveFg) {
  Output* fallback = nullptr;
  for (Device& d : devices) {
    for (Output& o : d.outputs) {
      if (!fallback && !o.lost && o.primary) fallback = &o;
      if (!o.lost && haveFg && EqualRect(&o.bounds, &fgMonitor)) return &o;
    }
  }
  if (fallback) return fallback;
  for (Device& d : devices) {
    for (Output& o : d.outputs) {
      if (!o.lost) return &o;
    }
  }
  return nullptr;
}

int main(int argc, char** argv) {
  setvbuf(stdout, nullptr, _IONBF, 0);
  timeBeginPeriod(1);
  int durationMs = 0;
  for (int i = 1; i + 1 < argc; i++) {
    if (std::string(argv[i]) == "--duration") durationMs = atoi(argv[i + 1]);
  }
  double started = nowSec();

  std::vector<Device> devices;
  std::string err;
  bool inited = initAll(devices, err);
  if (!inited) {
    printf("{\"type\":\"status\",\"status\":\"error\",\"message\":\"%s\"}\n", jsonEscape(err).c_str());
  } else {
    printf("{\"type\":\"status\",\"status\":\"ok\",\"message\":\"\"}\n");
  }

  double lastEmit = 0;
  double lastReinit = 0;
  int lastState = inited ? 1 : -1;
  bool reportedError = !inited;

  while (true) {
    double t = nowSec();
    if (durationMs > 0 && (t - started) * 1000.0 >= durationMs) break;

    // Foreground window and its monitor.
    std::string fg = foregroundProcess();
    RECT fgRect = {0, 0, 0, 0};
    bool haveFgMonitor = false;
    HWND fgHwnd = GetForegroundWindow();
    if (fgHwnd) {
      HMONITOR hm = MonitorFromWindow(fgHwnd, MONITOR_DEFAULTTONEAREST);
      MONITORINFO mi;
      mi.cbSize = sizeof(mi);
      if (hm && GetMonitorInfoW(hm, &mi)) { fgRect = mi.rcMonitor; haveFgMonitor = true; }
    }

    int activeOutputs = 0;
    for (Device& d : devices) {
      for (Output& o : d.outputs) {
        if (o.lost) {
          if ((t - o.lastRetry) >= 0.5) {
            o.lastRetry = t;
            if (duplicateOutput(d, o.output, o)) o.lost = false;
          }
          if (o.lost) continue;
        }
        activeOutputs++;
        for (int guard = 0; guard < 4; guard++) {
          DXGI_OUTDUPL_FRAME_INFO info;
          IDXGIResource* res = nullptr;
          HRESULT hr = o.dup->AcquireNextFrame(0, &info, &res);
          if (hr == S_OK) {
            if (res) res->Release();
            o.dup->ReleaseFrame();
            // LastPresentTime is zero for pointer-only updates: do not count them.
            if (info.LastPresentTime.QuadPart != 0) o.frameTimes.push_back(nowSec());
            continue;
          }
          if (hr == DXGI_ERROR_ACCESS_LOST) {
            releaseOutput(o);
            o.lost = true;
            o.lastRetry = t;
          } else if (hr == DXGI_ERROR_INVALID_CALL) {
            // Frame already released; try again next loop.
          }
          break;
        }
      }
    }

    if (devices.empty() && (t - lastReinit) >= 1.0) {
      lastReinit = t;
      err.clear();
      inited = initAll(devices, err);
      if (!inited && !reportedError) {
        printf("{\"type\":\"status\",\"status\":\"error\",\"message\":\"%s\"}\n", jsonEscape(err).c_str());
        reportedError = true;
      }
    }

    if ((t - lastEmit) >= 0.5) {
      lastEmit = t;
      int state = activeOutputs > 0 ? 1 : 0;
      if (state != lastState) {
        if (state == 0) {
          printf("{\"type\":\"status\",\"status\":\"error\",\"message\":\"Screen capture is unavailable. Try windowed or borderless mode.\"}\n");
        } else {
          printf("{\"type\":\"status\",\"status\":\"ok\",\"message\":\"\"}\n");
        }
        lastState = state;
      }

      Output* out = pickOutput(devices, fgRect, haveFgMonitor);
      double fps = 0.0;
      double frameTimeMs = 0.0;
      double low1 = -1.0;
      if (out) {
        auto& times = out->frameTimes;
        // Keep the last 10 seconds.
        size_t drop = 0;
        while (drop < times.size() && times[drop] < t - 10.0) drop++;
        if (drop) times.erase(times.begin(), times.begin() + static_cast<long long>(drop));

        int inLastSecond = 0;
        std::vector<double> intervals;
        for (size_t i = 0; i < times.size(); i++) {
          if (times[i] >= t - 1.0) inLastSecond++;
          if (i > 0) {
            double dt = times[i] - times[i - 1];
            if (dt > 0 && dt < 2.0) intervals.push_back(dt);
          }
        }
        fps = static_cast<double>(inLastSecond);
        if (!intervals.empty()) {
          double sum = 0;
          for (double dt : intervals) sum += dt;
          frameTimeMs = (sum / static_cast<double>(intervals.size())) * 1000.0;
          // 1% low: 99th percentile frame time over the last 10 s.
          if (intervals.size() >= 20) {
            std::sort(intervals.begin(), intervals.end());
            size_t idx = static_cast<size_t>(std::floor(static_cast<double>(intervals.size()) * 0.99));
            if (idx >= intervals.size()) idx = intervals.size() - 1;
            double worst = intervals[idx];
            if (worst > 0) low1 = 1.0 / worst;
          }
        }
      }
      // Prune the other outputs too.
      for (Device& d : devices) {
        for (Output& o : d.outputs) {
          auto& vt = o.frameTimes;
          size_t k = 0;
          while (k < vt.size() && vt[k] < t - 10.0) k++;
          if (k) vt.erase(vt.begin(), vt.begin() + static_cast<long long>(k));
        }
      }

      if (low1 >= 0) {
        printf("{\"type\":\"sample\",\"fps\":%.1f,\"frameTimeMs\":%.2f,\"low1\":%.1f,\"foreground\":\"%s\",\"output\":\"%s\"}\n",
               fps, frameTimeMs, low1, jsonEscape(fg).c_str(), out ? jsonEscape(out->deviceName).c_str() : "");
      } else {
        printf("{\"type\":\"sample\",\"fps\":%.1f,\"frameTimeMs\":%.2f,\"low1\":null,\"foreground\":\"%s\",\"output\":\"%s\"}\n",
               fps, frameTimeMs, jsonEscape(fg).c_str(), out ? jsonEscape(out->deviceName).c_str() : "");
      }
    }

    Sleep(1);
  }
  return 0;
}
