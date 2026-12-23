# Aether Studio

A GPU-composited digital illustration workstation for Windows, with an original sci-fi interface. It is inspired by ibisPaint's feature set but uses none of its branding or assets.

It ships as **one standalone `.exe`**: a small native Go program that opens a window hosting the app in Windows' built-in WebView2 runtime. There is no Electron, no Tauri and no installer. The whole app is embedded in the executable.

## Features

- **Brush engine:** 27 presets (pens, pencils, markers, airbrushes, watercolor, oil, charcoal, chalk, spray, stamps, erasers, blur, smudge). Pressure, tilt and velocity dynamics; stabilizer; spacing; start and end taper; canvas-anchored paper grain; imported image tips. Watercolor and oil pick up and mix canvas colour.
- **Brush History and Custom Brushes:** history is recorded automatically; custom presets can be created, duplicated, renamed, reordered, deleted and imported or exported (`.aetherbrush`).
- **Layers:** raster, vector (editable strokes), text (editable) and folders. Clipping, Alpha Lock, merge down, merge visible, import images.
- **28 blend modes**, computed per pixel in a WebGL2 shader.
- **33 FX** (colour, blur, lighting, artistic, distortion) with live preview, hold-to-compare, split view, and apply to the layer or as a new layer. Effects respect the selection.
- **Tools:** brush, eraser, eyedropper, bucket fill, selection (rectangle / ellipse / magic wand), lasso, transform, text, shape, blur, smudge, hand, ruler and symmetry, gradient.
- **Canvas:** zoom, pan, rotate and flip; pixel grid; rulers and guides; canvas and image resize.
- **Canvas Focus Mode (Tab):** hides the whole interface without moving the canvas, with an optional auto-hiding HUD.
- **Files:** `.aether` projects (layers stay editable), PNG / JPEG / transparent PNG export, autosave with crash recovery, native Open/Save dialogs, drag-and-drop.
- **Workspace:** customizable shortcuts; resizable, collapsible, reorderable panels; reduced-motion support.

## Requirements

Windows 10 or 11 (x64) with the Microsoft Edge WebView2 Runtime, which comes preinstalled on both. Settings, brushes and autosaves are stored in `%APPDATA%\AetherStudio`.

## Building

You need Go 1.22 or newer.

```powershell
# on Windows
.\build.ps1          # -> dist\AetherStudio.exe
```

```bash
# cross-compile from Linux / macOS
./build.sh           # -> dist/AetherStudio.exe
```

Pushes to `main` are also built by GitHub Actions; the exe is attached to the workflow run as an artifact. Tags matching `v*` attach it to a GitHub Release.

The icon and DPI-awareness manifest are compiled into `rsrc_windows_amd64.syso`. Regenerate it only if `build/app.ico` or `build/app.manifest` change (see `build.sh`).

## Development

On non-Windows systems, `go run .` starts the same local service without a window and prints a URL and access token. `tests/smoke_test.py` uses that to drive the app in headless Chrome:

```bash
pip install playwright && python -m playwright install chromium
python tests/smoke_test.py
```

Set `AETHER_DEBUG=1` before launching the exe to enable WebView2 developer tools.

## Layout

| Path | Contents |
|---|---|
| `main_windows.go` | Native window, WebView2 host, file dialogs, fullscreen, close guard |
| `server.go` | Embedded web server and token-protected local file API |
| `main_other.go` | Windowless development host |
| `web/js/engine/` | Renderer and compositor, blend modes, brush engine, FX, document model, history, project format |
| `web/js/tools/` | Tools |
| `web/js/managers/` | Brushes, colours, rulers, FX sessions |
| `web/js/ui/` | Interface: shell, panels, dialogs, widgets |
| `build/` | Icon and Windows manifest |

## Known limitations

- On vector layers the eraser removes whole strokes; individual points can't be edited.
- A selection can't be moved without its pixels (use Transform to move the selected content).
- ibisPaint `.ipv` projects and Photoshop `.abr` brushes can't be imported.
- Canvas size is limited by the GPU (up to 8192 px per side).
