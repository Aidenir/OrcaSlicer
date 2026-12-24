# OrcaSlicer Web UI — Roadmap

Goal: a native browser UI for OrcaSlicer (React + WebGL, no VNC), backed by a headless server that does all
heavy work (slicing, mesh ops, presets, printer communication). The UI should look and behave like the desktop
app. The whole thing lives beside the existing code and changes as little of it as possible, so merging upstream
releases stays routine.

For current progress on `webui/main`, see [work package status](#6-milestones-and-work-packages).
The architecture and API sections describe the target design. See [README.md](README.md) for available features.

For the next desktop compatibility work, see [M11](#m11--desktop-compatibility).
Start with the global build plate selector, Preferences and the plugin manager.
M11 covers existing printers only.

**Web UI priorities**

1. **AMS and multicolour management** (M5-10, M6-3). Connect filament setup, colour assignments and AMS tray management through to print review.
2. **Elegoo Centauri Carbon 2** (M7-6). Prioritize this model ahead of the other M7 integrations.
3. **Preview plate context menu** (M2-9). Start with **Add Primitive** on an empty plate, then complete the desktop menu.
4. **Top navigation spacing** (M9-8). Give the main tabs a little more room around their icons and labels.
5. **Desktop dark theme** (M9-9). Match the desktop reference in Prepare and Preview.

**Decisions so far**

- **One user.** A self-hosted server for one person (home server / NAS), with several open projects. No accounts,
  roles or collaboration.
- **Bambu Lab printers first.** Printing to and monitoring Bambu printers comes before any other printer family.
  - **Target every Bambu model.** The test printer is a P2S (model id `N7`), but no code may assume it: model
    differences come from the per-model capability files (§1) and are tested against recorded reports from other
    models (M5-9).
  - **Firmware is unknown and varies.** The server should detect what the printer allows (normal LAN mode, LAN-only,
    Developer mode) and tells the user what to change, instead of assuming one mode.
- **Local network by default.** Elegoo Cloud is opt-in for CC2. Bambu cloud (account login, cloud relay, remote
  camera) is out of scope. Remote access, if wanted, is the user's VPN or reverse proxy to the server.
- **Touch and phones later, but designed in now.** The first UI targets desktop browsers. Every component must still
  work with touch and narrow screens being added later without a rewrite (see §7, "Touch-ready rules").

---

## 1. What the codebase already gives us

Surveyed on the current `main` (Dec 2026). These findings drive the architecture.

| Finding | Where | Why it matters |
|---|---|---|
| **libslic3r is wx-free and builds alone** (`-DSLIC3R_GUI=OFF`) | `src/libslic3r/`, `CMakeLists.txt:112` | The server can link the real slicing engine with no wxWidgets, no display, no OpenGL. |
| Model, 3MF (incl. Bambu plate data), presets, arrange, orient, cut, emboss, measure, TriangleSelector painting, MMU segmentation, AppConfig, GCodeProcessor all live in libslic3r | `Model.cpp`, `Format/bbs_3mf.cpp`, `PresetBundle.cpp`, `ModelArrange.cpp`, `Orient.cpp`, `CutUtils.cpp`, `Emboss.cpp`, `Measure.cpp`, `TriangleSelector.cpp`, `GCode/GCodeProcessor.cpp` | Almost every editing operation has a GUI-free core. The GUI layer mostly orchestrates and draws. The exception is undo/redo: `slic3r/Utils/UndoRedo.cpp` snapshots the Model with cereal but also pulls in `Selection`, gizmos and `Plater`. |
| **The CLI already does headless plate-aware orchestration**: load 3MF/STL, load presets, orient, arrange, slice per plate, export 3MF with plate data | `src/OrcaSlicer.cpp` (CLI class, ~8.7k lines) | Reference implementation for the server's project/plate pipeline. Its only GL use is GLFW thumbnails, which the web client can render instead. |
| All settings metadata is data: key, type, label, tooltip, category, sidetext, min/max, enums + labels, mode (simple/advanced/develop) | `print_config_def` in `src/libslic3r/PrintConfig.cpp` | The settings UI can be **generated**, and regenerates itself on every upstream merge. |
| Settings **layout** (pages → option groups → lines) is code, but very regular: `add_options_page(...)`, `new_optgroup(...)`, `append_single_option_line(...)` (~800 calls) | `src/slic3r/GUI/Tab.cpp` (`TabPrint::build`, `TabFilament::build`, `TabPrinter::build`, …) | A source extractor can turn it into JSON, so the web tabs mirror the desktop tabs exactly. |
| Enable/disable/visibility logic for options | `src/slic3r/GUI/ConfigManipulation.cpp` | Pure logic behind `std::function` callbacks, but mixed with wx dialogs. Needs a guarded port (see §3). |
| **libvgcode** (the G-code preview renderer) is standalone, has a GLES path and already supports `EMSCRIPTEN` in its CMake | `src/libvgcode/CMakeLists.txt:5,64`, `src/libvgcode/src/ShadersES.hpp` | The preview can be the **same renderer compiled to WebAssembly + WebGL2**, so it looks identical to the desktop. |
| GCodeProcessorResult → libvgcode input conversion | `src/slic3r/GUI/LibVGCode/LibVGCodeWrapper.cpp` (only GUI dep: one `3DScene.hpp` include) | Server converts, ships compact binary vertex arrays to the browser. |
| Printer protocols sit behind an agent interface | `src/slic3r/Utils/IPrinterAgent.hpp`, `NetworkAgent`, `docs/HLSD/printer-agent.md` | Server can host the same agents. `Http.cpp`, `Bonjour.cpp`, `NetworkAgent.cpp`, `OrcaPrinterAgent.cpp`, `BBLNetworkPlugin.cpp` have no wx dependency. |
| **Bambu printers are driven through Bambu's proprietary network plugin**, a shared library downloaded at runtime and loaded with `dlopen` | `slic3r/Utils/BBLNetworkPlugin.cpp` (wx-free), `BBLPrinterAgent.cpp` / `BBLCloudServiceAgent.cpp` (only a `GUI_App` include each), download logic in `GUI_App::download_plugin` | The server can load the same plugin and talk to Bambu printers exactly as the desktop does (we use only its LAN side). The plugin decides the server's CPU architecture and OS (Linux x86-64 is the known-good target). |
| **Per-model Bambu capabilities are data**: one JSON file per model id (camera, fans, chamber, AMS type, calibrations, temperature ranges, `support_*` flags), read by `DeviceCore/DevConfigUtil.cpp` | `resources/printers/<model_id>.json` (e.g. `N7.json` = P2S) | The web UI shows or hides each control from these flags, exactly as desktop, so new models arrive with upstream merges and no web code change. |
| The Bambu printer state model and the print/monitor screens are GUI-heavy | `GUI/DeviceManager.cpp` (`MachineObject`, parses the printer's JSON reports), `GUI/DeviceCore/*` (mostly wx-free), `GUI/Jobs/PrintJob.cpp`, `GUI/SelectMachine.cpp`, `GUI/StatusPanel.cpp` | The report parsing and state are the biggest piece of logic to reuse. Prefer reusing `DeviceCore` directly and porting `MachineObject`'s parsing (bucket B, §3). The screens are rebuilt in React. |
| Bambu printers print a *sliced 3MF* (`.gcode.3mf`: G-code + plate thumbnails + slice info), not bare G-code | `Format/bbs_3mf.cpp`; CLI `--slice` + `--export-3mf` produces it | The server must produce the same file. The golden test compares sliced 3MFs, not only G-code. |
| An MQTT client already exists (async_mqtt + Beast) | `slic3r/Utils/OrcaMqttConnection.cpp`, `deps/AsyncMqtt` | Available for a plugin-free Bambu LAN path if needed (§8). |
| `PrintHost` family (OctoPrint, Moonraker, Duet, PrusaLink, …) and `DeviceManager` do depend on wx/GUI_App | `src/slic3r/Utils/OctoPrint.cpp`, `Moonraker.cpp`, `GUI/DeviceManager.cpp` | Need thin ports or small upstream-able refactors (see §3). `GUI/DeviceCore/*` is mostly wx-free. |
| Theme colours (light/dark pairs, Orca teal `#009688`), ~1,200 SVG icons, many HTML pages (home, setup wizard, dialogs) | `src/slic3r/GUI/Widgets/StateColor.cpp`, `resources/images/*.svg`, `resources/web/**` | Directly reusable for the desktop look. |
| Translations for 30+ languages keyed by English msgid | `localization/i18n/*/OrcaSlicer_*.po` | If the web UI uses the **same English strings**, it inherits every translation for free. |
| An in-process automation/MCP server with a JSON command catalog, Boost.Beast already a dependency | `docs/HLSD/mcp-server.md`, `src/libslic3r_automation` | Useful as a design reference and for a dev-only "drive the desktop app from the web" bridge, but it runs inside the GUI process, so it is **not** the web backend (see §2). |

---

## 2. Architecture

```
 Browser ─────────────────────────────────────────────────────────────────────────┐
 │ React + TypeScript (Vite)                                                      │
 │  ├─ App shell: top bar, Prepare / Preview / Device tabs, sidebar, object list   │
 │  ├─ Settings UI generated from config-schema.json + tab-layout.json             │
 │  ├─ Prepare scene: three.js (WebGL2) — bed, plates, meshes, gizmos              │
 │  └─ Preview: libvgcode.wasm (same renderer as desktop) on a WebGL2 canvas       │
 │        ▲ REST (JSON)      ▲ WebSocket (events, progress)   ▲ binary (meshes, toolpaths)
 └────────┼──────────────────┼──────────────────────────────┼────────────────────┘
          │                  │                              │
 orca-server (C++17, headless, links libslic3r with SLIC3R_GUI=OFF)
 │  HTTP/WS: Boost.Beast         Auth: token / reverse proxy
 │  Session/Project manager  ── Model + plates + per-object config + undo stack
 │  Preset service           ── PresetBundle, AppConfig, system profiles, user presets
 │  Slicing service          ── Print per plate, background job, GCodeProcessor, validate()
 │  Mesh service             ── arrange, orient, cut, simplify, repair, emboss, paint
 │  Toolpath service         ── GCodeProcessorResult → libvgcode vertex buffers
 │  Printer service          ── IPrinterAgent / PrintHost ports, discovery, camera proxy
 └─ Storage: <datadir> (same layout as desktop: user presets, projects, plugins later)
```

### Why a headless server, and not the alternatives

- **GUI app in Xvfb + streamed** — the VNC experience you want to avoid.
- **GUI app in Xvfb driven through the existing MCP command catalog** — reuses the most code, but every web user
  shares one desktop UI state, needs a virtual display, and the browser would still need its own renderer fed by
  data the MCP layer was not designed to stream. Good as a *dev prototype* only (optional task M0-8).
- **Compile all of libslic3r to WASM** — slicing is CPU/memory heavy (TBB, CGAL, OCCT), and printers are reachable
  only from the LAN side. Keep heavy work server-side; only the preview renderer goes to WASM.

### Key design choices

1. **The server owns the truth.** Model, plates, configs and undo history live on the server. The client holds a
   mirror and sends *operations* (`move instance`, `set option`, `arrange plate`), never full state. Optimistic
   local transforms during drags; the server confirms on mouse-up.
2. **One operation = one undo step.** The server keeps its own snapshot stack of the Model (cereal serialization, as
   `slic3r/Utils/UndoRedo.cpp` does), since the desktop stack is tied to GUI selection and gizmo state.
3. **Binary where it's big:** meshes as indexed `Float32Array`/`Uint32Array` (content-hashed, cached by the
   browser); toolpaths as libvgcode `PathVertex` arrays, chunked per layer range and streamed.
4. **Generated, not hand-written, wherever upstream data exists:** config schema, tab layout, translations, theme
   tokens, icon sprites, printer/vendor list, bed models/textures. Regenerated in CI after each upstream merge.
5. **Same datadir format as desktop,** so a user can point both at the same profiles, and 3MF round-trips
   byte-compatible with the desktop app.
6. **Single user.** One server per person, several open projects, one shared datadir. Multi-user and
   collaboration are out of scope.
7. **The server sits on the printer's LAN.** Bambu LAN mode, discovery (SSDP/mDNS) and camera streams all need it.
   Docker runs with `network_mode: host`.
8. **Responsive and touch-ready from the first component** even though the phone layout ships later (§7).

---

## 3. Keeping upstream merges easy (the rules every agent follows)

All new code goes under a new top-level folder. Changes outside it fall into exactly three buckets:

| Bucket | Rule | Example |
|---|---|---|
| **A. Zero-touch reuse** (default) | Link or compile upstream sources unmodified from `webui/server/CMakeLists.txt` by path. | libslic3r; `slic3r/Utils/Http.cpp`, `Bonjour.cpp`, `NetworkAgent.cpp`, `BBLNetworkPlugin.cpp`, `OrcaPrinterAgent.cpp`; `GUI/DeviceCore/*` where wx-free; `libvgcode` |
| **B. Guarded port** | When upstream logic is wx-tangled, copy the *logic* into `webui/server/ported/`, and register each source file and its hash in `webui/upstream-watch.json`. CI fails when an upstream file changes, and the agent re-syncs the port. | `ConfigManipulation.cpp` toggle logic, `MachineObject` report parsing, `PrintJob` print-request building, PartPlate grid math, `BackgroundSlicingProcess` export steps, `OctoPrint.cpp`/`Moonraker.cpp` upload |
| **C. Core patch** (last resort) | Minimal, upstream-able refactors only (e.g. move a pure function from GUI to libslic3r). Each one logged in `webui/CORE_PATCHES.md` with the reason, and ideally sent upstream as its own PR. | The one-line `add_subdirectory(webui)` hook; maybe dropping the `3DScene.hpp` include from `LibVGCodeWrapper.cpp` |

Target: **bucket C stays under ~5 small patches.** The expected minimum is a guarded
`option(ORCA_BUILD_WEBUI ...)` + `add_subdirectory(webui)` in the root `CMakeLists.txt`.

**Upstream sync procedure** (scripted in `webui/tools/sync-upstream.sh`, run by a scheduled CI job):
1. Merge the upstream tag into the fork.
2. Rebuild `orca-server`; regenerate `config-schema.json`, `tab-layout.json`, translations, icons, theme tokens.
3. Run `upstream-watch` check → list of ported files needing review.
4. Run golden tests: slice the fixture 3MF set through the CLI **and** through `orca-server`; G-code and the
   sliced 3MF contents must match (modulo timestamps and thumbnails). This proves the server slices exactly like
   desktop. The fixture set leads with Bambu printer profiles.
5. Run the client's visual regression suite (Playwright screenshots).

---

## 4. Repository layout

```
webui/
  ROADMAP.md                this file
  README.md                 how to build and run
  CORE_PATCHES.md           ledger of bucket-C changes
  upstream-watch.json       ported files → upstream source path + hash
  CMakeLists.txt            builds orca-server, schema tools, libvgcode.wasm (when EMSCRIPTEN)
  server/
    main.cpp                arg parsing, datadir, resources dir, listen address
    http/                   Beast HTTP + WebSocket, routing, auth, static file serving
    session/                Project, PlateSet, UndoStack, operation dispatcher
    services/               presets, slicing, mesh, toolpaths, printers, files
    ported/                 bucket-B ports (each file headed by its upstream source + hash)
  protocol/
    openapi.yaml            REST surface
    events.schema.json      WebSocket event types
    binary.md               mesh / toolpath wire formats
  tools/
    schema_dump/            C++: dumps print_config_def → config-schema.json
    tab_layout_extract.py   parses Tab.cpp → tab-layout.json (fails on unknown constructs)
    po2json.py              .po → per-language JSON for the client
    theme_extract.py        StateColor.cpp / GUI_App colours → CSS variables
    icons_build.py          resources/images/*.svg → sprite / React components
    sync-upstream.sh
  wasm/
    vgcode/                 Emscripten build + thin JS binding for libvgcode
  client/
    package.json, vite.config.ts
    src/app/                shell, routing, tabs
    src/ui/                 design system: Button, ComboBox, SpinInput, CheckBox, TabCtrl… (desktop look)
    src/settings/           generated settings renderer
    src/prepare/            three.js scene, camera, bed, plates, selection, gizmos
    src/preview/            libvgcode canvas, legend, layer & move sliders
    src/objects/            object list tree, per-object settings, modifiers
    src/device/             printer list, upload, monitor
    src/api/                generated TS client from openapi.yaml + WS client
    src/i18n/
  docker/
    Dockerfile              multi-stage: deps → orca-server → client build → slim runtime
  tests/
    server/                 Catch2 tests for services
    golden/                 CLI-vs-server G-code comparison
    e2e/                    Playwright
```

---

## 5. API sketch

REST (JSON, versioned `/api/v1`), WebSocket `/api/v1/events`, binary blobs under `/api/v1/blobs/{hash}`.

| Area | Examples |
|---|---|
| Projects | `POST /projects` (new), `POST /projects/import` (3MF/STL/STEP/OBJ upload), `GET /projects/{id}` (scene graph: plates, objects, volumes, instances, transforms, mesh hashes, per-object config diffs), `GET /projects/{id}/export.3mf` |
| Operations | `POST /projects/{id}/ops` with `{op: "instance.transform" \| "object.delete" \| "plate.arrange" \| "object.orient" \| "object.cut" \| "volume.add_modifier" \| "config.set" \| …}` → returns new revision + diff. `POST /ops/undo`, `/ops/redo` |
| Presets | `GET /presets?type=print\|filament\|printer`, `GET /presets/{type}/{name}`, `PUT` (save), `POST /presets/select`, `GET /presets/diff` (dirty state / compare), vendor/printer catalogue for the setup wizard |
| Schema | `GET /schema/config`, `GET /schema/layout`, `POST /schema/toggles` (config → enabled/visible option sets, from the ConfigManipulation port) |
| Slicing | `POST /projects/{id}/plates/{n}/slice`, progress + warnings over WS, `GET …/gcode`, `GET …/gcode/lines` (the preview's G-code window), `GET …/toolpaths` (binary, chunked), `GET …/stats` (time, filament, cost per feature) |
| Printers | `GET /printers` (bound + discovered), `POST /printers/bambu/lan` (IP + serial + access code), `POST /printers/{id}/print` (plate, AMS mapping, options), `GET /printers/{id}/status` (WS stream), `POST /printers/{id}/commands` (temps, fans, jog, light, pause/resume/stop), `GET /printers/{id}/files`, camera proxy |
| Files | thumbnails written by client: `PUT /projects/{id}/plates/{n}/thumbnail` (client renders via WebGL; server embeds in 3MF/G-code) |

WS events: `project.changed{rev, diff}`, `slice.progress{plate, pct, msg}`, `slice.done`, `slice.warning`,
`printer.status`, `job.*`, `notification` (mirrors desktop NotificationManager kinds).

---

## 6. Milestones and work packages

Each work package (WP) is sized for one agent session or a small series, has explicit inputs/outputs, and lists
what it depends on. Packages in the same milestone without a dependency arrow can run **in parallel**.

✅ **Done** means the scoped work is implemented. 🟡 **Partial** identifies remaining work or acceptance checks.
⬜ **Open** means the requested capability is outstanding. ➖ **Skipped** marks an unnecessary optional task.

Saved printer controls require `--bambu-controls`. Sending an archive to storage does not start a print.
[Replay and transport tests](README.md) do not establish physical printer compatibility.

### M0 — Foundations and spikes (all parallel)

| WP | Status | Task | Output / acceptance |
|---|---|---|---|
| **M0-1** | ✅ Done | Build skeleton: `webui/CMakeLists.txt`, root hook (`ORCA_BUILD_WEBUI`, off by default), `orca-server` "hello" that links libslic3r with `SLIC3R_GUI=OFF`, serves `/api/v1/health` and static files. Log hook in `CORE_PATCHES.md`. | Builds on Linux in CI; desktop build unaffected with option off. |
| **M0-2** | ✅ Done | `schema_dump` tool: iterate `print_config_def`, emit every option's metadata (type, label, full_label, category, tooltip, sidetext, min/max, enum values+labels, mode, default, nullable, gui_type/flags) to `config-schema.json`. | JSON covers 100% of keys; unit test checks a handful of known options. |
| **M0-3** | ✅ Done | `tab_layout_extract.py`: parse `TabPrint/TabFilament/TabPrinter/TabPrintModel/…::build()` into `{tab → pages[icon,title] → groups[title,icon] → lines[options, label, sidetext]}`; hard-fail on unrecognised constructs and list them. Document the handful of custom widgets (bed shape, plate type, extruder pages, custom G-code editors) as `widget:` entries. | Output matches the desktop tab structure; CI job runs it. |
| **M0-4** | ✅ Done. [WebGL2 demo and benchmark](wasm/vgcode/README.md#real-slice-benchmark) rendered a 49.86 MB slice. Shadows work. Translucent filaments draw opaque under GLES. | **libvgcode → WASM spike**: Emscripten build of `src/libvgcode` with `ENABLE_OPENGL_ES`, a JS binding (`init`, `load(buffer)`, `render(view, proj)`, view-range/visibility setters), render a canned toolpath dump in a bare WebGL2 page. Check that the Orca-specific features (shadows, translucent filaments) work under GLES/WebGL2. | Demo page renders a real print; perf numbers for a 50 MB G-code. |
| **M0-5** | ✅ Done | Toolpath dump: server-side conversion using `LibVGCodeWrapper.cpp` (zero-touch if possible, otherwise bucket-C patch for the `3DScene.hpp` include) and a binary format in `protocol/binary.md`. | Feeds M0-4; round-trip test. |
| **M0-6** | ✅ Done. Tokens, icons, fonts and [five native desktop references](client/reference/README.md) captured with desktop MCP on Linux. | Design tokens and assets: `theme_extract.py` (light/dark colour pairs → CSS vars), `icons_build.py` (SVG → React icon components), font choices matching desktop, screenshots of the desktop main views as reference images in `webui/client/reference/`. | Token CSS + icon package + reference shots. |
| **M0-7** | ✅ Done | Client scaffold: Vite + React + TS, ESLint/Prettier, Zustand, TanStack Query, generated API client from `openapi.yaml`, i18n loader using `po2json.py` output, Playwright set-up. | `npm run dev` shows an empty shell in the Orca theme, language switch works. |
| **M0-8** *(optional)* | ➖ Skipped. The server is available. | Dev bridge: a throwaway page that talks to the desktop app's MCP server to sanity-check UX flows before the server exists. | Only if useful; never shipped. |
| **M0-9** | ✅ Done. Full builds run on manual dispatch. | CI + sync tooling: `upstream-watch.json` checker, `sync-upstream.sh`, workflow that builds server + client and runs the extractors. | Green pipeline; failing check demo. |
| **M0-10** | 🟡 Partial. Direct MQTT received live P2S LAN status and both MQTT and FTPS responded to TLS. Verify vendor plugin, firmware modes, camera, commands and uploads. | **Bambu connectivity spike (critical path):** inside a Linux x86-64 container with no display, download and load the Bambu network plugin through `BBLNetworkPlugin`, connect to the P2S in LAN mode (IP + serial + access code), receive and log the push reports, send one harmless command (chamber light), upload a file, and open the local camera stream. Record the plugin version, the printer's firmware version, which of these worked in normal LAN mode, LAN-only mode and Developer mode, and **save the raw reports as fixtures** for M5-9. | Written findings in `webui/docs/bambu-spike.md` + the throwaway program + report fixtures. Decides between plugin path and plugin-free path (§8). |

### M1 — Walking skeleton: upload → choose presets → slice → download (depends on M0-1, M0-2, M0-7)

| WP | Status | Task | Output / acceptance |
|---|---|---|---|
| **M1-1** | ✅ Done | Preset service: load `PresetBundle` from resources + datadir, list/select printer/filament/process, compatibility filtering, apply selected to a `DynamicPrintConfig`. Reference: CLI `load_settings` paths and `PresetBundle`. | REST endpoints; tests against bundled profiles. |
| **M1-2** | ✅ Done. Two-plate desktop 3MF import verified in M2-8. | Project service: create/import (STL/3MF/OBJ/STEP via `Model::read_from_file` / `bbs_3mf`), plate data, revisioned scene graph, mesh blobs by content hash. Reference: CLI 3MF + plate handling. | Import a desktop-made multi-plate 3MF and list plates/objects identical to desktop. |
| **M1-3** | ✅ Done. All ten 2.6.0-dev CLI comparisons match executable G-code, time and filament. Packaging differences remain under M5-5. | Slicing service: per-plate `Print` (FFF), background job on TBB with cancel, progress → WS, `validate()` warnings, G-code export incl. `GCodeProcessor` post-processing. Port the export/post-process steps of `BackgroundSlicingProcess` (bucket B). | **Golden test**: server G-code == CLI G-code for 10 fixture projects. |
| **M1-4** | ✅ Done. Job list refresh preserves concurrent progress events. New job failures are visible across tabs. Prepare and Preview show per-plate errors, including rejected requests. Slice all continues after a rejection and tracks progress across plates. | WebSocket event bus + job registry (progress, cancel, errors). | Client can watch and cancel a slice. |
| **M1-5** | ✅ Done | Client: minimal shell — top bar, sidebar with three preset combos, file drop, "Slice plate", progress bar, download G-code. | End-to-end Playwright test. |
| **M1-6** | ✅ Done. [Compose](docker/compose.yaml) builds the multi-stage image, binds to localhost and persists /data in a named volume. | Docker image (multi-stage) + `docker compose` example with a volume for the datadir. | `docker run` → working UI on `:8080`. |

### M2 — Prepare view parity (depends on M1)

| WP | Status | Task |
|---|---|---|
| **M2-1** | ✅ Done. View cube, six axial views, projection switch and hover highlighting. | three.js scene: camera controls matching desktop (orbit/pan/zoom bindings, view cube / preset views, perspective/ortho), lighting/material mimicking the desktop gouraud shader, selection outline, hover. |
| **M2-2** | ✅ Done. Bundled vendor STL and texture assets with a grid fallback, including 18 Elegoo profiles and Centauri A/B markings. Desktop markings for six surfaces on compatible 256 mm Bambu beds. P2S surface depth checked in Prepare and Preview at multiple angles in perspective and orthographic views. | Bed and plates: bed shape from printer config, vendor bed models/textures from `resources/profiles/<vendor>/`, multi-plate grid layout (port PartPlate grid math, bucket B), plate toolbar (arrange, orient, lock, settings, delete). |
| **M2-3** | ✅ Done | Object ops on server: transform, delete, clone, split to objects/parts, center, drop to bed, mirror, arrange (`ModelArrange`), orient (`Orient`), move between plates — each an undoable op. |
| **M2-4** | ✅ Done. Selection-sized handles and stable drag previews. | Gizmos (client) — move, rotate, scale, place-on-face — with live local preview, commit on release. Visual style copied from desktop gizmos. |
| **M2-5** | ✅ Done. Submenus stay open after mouse hover and click, and toggle on touch. | Object list tree (objects → parts / modifiers / negative volumes / support blockers, per-plate grouping), context menus mirroring the desktop right-click menu, and the object manipulation panel (position/rotation/scale fields). |
| **M2-6** | ✅ Done. Desktop shortcut generation, cross-project clipboard and job notifications. | Undo/redo, keyboard shortcuts (generated from `docs/HLSD/keyboard-shortcuts.md` / the desktop shortcut table), notifications panel. |
| **M2-7** | ✅ Done. Revision-checked WebGL thumbnails for project, sliced archive and G-code export. | Client-side thumbnails (offscreen WebGL render per plate in the desktop's thumbnail styles) uploaded to the server for G-code/3MF. |
| **M2-8** | ✅ Done. Two-plate round trip with the OrcaSlicer 2.5.4 desktop CLI. Web import keeps the active global presets. | Save/load project 3MF; round-trip test with the desktop app (open in desktop, compare). |
| **M2-9** | ✅ Done. Shared plate menu in Prepare and Preview. Browser and Release API tests cover empty plates, plate 2, replace, undo and stale slices. Browsers require selecting local files again. | Right-click the plate in Preview to create a standalone primitive without selecting an object. Match desktop order, submenus and enabled states for Select All, Select All Plates, Delete All, Arrange, Auto Rotate, Order By, Modify, Edit Plate Name, Lock, Delete Plate, Add Primitive, Add Handy models, Add Models, Reload All and Replace all with 3D files. Verify the target plate, undo and slice invalidation after edits. |
| **M2-10** | ✅ Done. Chromium checks in both themes cover moving, collapsing, maximizing, restoring and closing after a viewport resize. | Give complex dialogs a desktop title bar, a distinct border and shadow, and a dimmed backdrop. Preserve form state and modal focus. |

### M3 — Settings parity (depends on M0-2, M0-3, M1-1; parallel with M2)

| WP | Status | Task |
|---|---|---|
| **M3-1** | ✅ Done. Pattern menus and selected values show desktop SVGs. Verified mouse, keyboard and touch input in Chromium. | Generated settings renderer: one field component per option type (`coFloat`, `coPercent`, `coFloatOrPercent`, `coInt`, `coBool`, `coEnum`, `coString`, vectors, points), sidetext, tooltips, simple/advanced/expert mode, search box. Desktop look via the M0-6 tokens. |
| **M3-2** | 🟡 Partial. Generated tabs including M3-9, bed geometry and G-code placeholders work. Global surface and custom preset editors are available. See M11-5 through M11-7 for remaining desktop checks. | Process / Filament / Printer tabs from `tab-layout.json`, including per-extruder pages and the custom widgets (bed shape dialog, custom G-code editor with placeholder list, plate type, etc.). |
| **M3-3** | ✅ Done | ConfigManipulation port (bucket B): enable/disable + show/hide rules evaluated server-side, plus the "this change also requires …" prompts returned as structured questions the client shows as dialogs. |
| **M3-4** | ✅ Done | Preset management: dirty markers, save / save as / delete / rename, compare presets dialog, "unsaved changes" dialog, inheritance and system-vs-user distinction, import/export bundles. |
| **M3-5** | ✅ Done | Per-object / per-part / per-layer-range / per-plate settings (TabPrintModel, TabPrintLayer, TabPrintPlate layouts), add-setting popup by category. |
| **M3-6** | ✅ Done | Setup wizard / printer selection: reuse `resources/web/guide` pages or rebuild them in React against `/presets/vendors`. |
| **M3-7** | ✅ Done. Native OrcaSlicer 2.6.0-dev and Release Web exchanged printer, filament and process presets both ways. Duplicate imports preserved existing entries. Browser tests cover Bambu bundle selection and the native importer restored a bundled SVG bed. | Exchange saved printer, filament and process presets as JSON, ZIP and desktop bundles | PresetArchive, PresetBundle |
| **M3-8** | 🟡 Partial. The Filament header opens the matrix for multi-filament projects. Automatic calculation across printer profiles, CC2 overrides and per-nozzle matrix and multiplier editing verified in Release and Chromium. Physical purge check remains. | Flush volumes as on desktop: automatic calculation, and the Flushing volumes dialog (matrix and multiplier editor). |
| **M3-9** | ✅ Done. Chromium showed all 16 controls against a Release server and saved retraction length. A simulated second extruder wrote to its active variant. | Expand desktop Retraction and Z-Hop lists and map extruder variants | M3-2, PublishSettings |

### M4 — Preview parity (depends on M0-4, M0-5, M1-3)

| WP | Status | Task |
|---|---|---|
| **M4-1** | ✅ Done | Production `libvgcode.wasm` package + React `<ToolpathCanvas>`, sharing the camera with the prepare scene so switching tabs keeps the view. Integer samplers are `highp`, so toolpaths of more than 32768 vertices draw correctly on GPUs that read lowp as 16 bits (checked on Hook.stl, AMD with Chrome). |
| **M4-2** | ✅ Done. Canceled mounts skip the initial transfer and buffer allocation. | Streaming: chunked toolpath download, progressive display while loading, memory caps for huge files. |
| **M4-3** | ✅ Done | Legend (feature types, colours, visibility toggles, per-feature time/filament), view-type switch (line type, height, width, speed, fan, temp, volumetric rate, filament, layer time, …). |
| **M4-4** | ✅ Done | Vertical layer slider (with custom G-code markers: colour change, pause, custom) and horizontal move slider; adding a colour change re-slices as desktop does. |
| **M4-5** | ✅ Done. New slices open in Summary. Completed plates show checkmarks. Print actions use the configured queue. Multi-plate export packages separate sliced 3MFs in a ZIP. See M5 for Bambu. | Slice info panel: print time per mode, filament/cost, warnings; "export G-code / print plate / print all" actions. |
| **M4-6** | ✅ Done | Also render the object meshes (shells) in preview, ghosted, like desktop. |
| **M4-7** | 🟡 Partial. Touch-first devices use a 1.5× canvas cap without multisampling. Physical phone memory and frame times remain unverified. | Reduce Preview framebuffer cost while keeping all toolpaths and slider precision on rotation. |
| **M4-8** | ✅ Done. Verified independent pages against original vertices, compressed transfers and fallback in mobile Chromium with simulated context loss. | Load an overview and exact layer ranges on demand for large slices, while retaining full G-code for export and print. |
| **M4-9** | ✅ Done. Checked restart recovery, preset invalidation, damaged files and sliced 3MF contents. | Persist recent plate results within a disk budget and discard stale or corrupt entries. |
| **M4-10** | 🟡 Partial. Chromium checks exact layer jumps without loading the entire preview and delayed slicing in Prepare. Verify on a physical phone. | Scrub across cached preview sections and optionally slice after edits. |
| **M4-11** | 🟡 Partial. Unit and Chromium tests cover the limits, the Full detail entry, the touch overview and the crash guard's memory of a cut-short load; unit and C++ tests cover the layout of packed chunks and the chunk query. No Chromium test serves a packed chunk. Full-detail chunks are sent packed (`?pack=1`: byte planes plus zlib, 7.5 times smaller on a real 204 MiB slice, 27.1 MiB on the wire) in spans of up to 16 chunks per request (`&count=N`), four spans at once, because Home Assistant's ingress inflates HTTP compression and each request through it costs about 0.4 s. Checked in Chrome inside the Home Assistant panel: a 204 MiB slice opens in full detail in 4.6 s on the local network, and a 461 MiB slice in 9.1 s; through a slow remote proxy chain the 204 MiB slice took 24 s, against 3.3 minutes unpacked. A full-detail load that was cut short, or that the viewer could not hold, makes the next visit to that slice open in the overview. The view flipping between overview and full detail during a load (the guard read its own marker) is fixed but has no automated test. Low-memory desktops and physical phones remain unverified. | Open large previews in full detail on devices that are not phones, tablets or low-memory browsers, whatever the window width: 512 MiB with 8 GB reported, 256 MiB otherwise, and 192 MiB on phones, tablets and browsers reporting under 4 GB. |

### M5 — Bambu: print from the web (depends on M1-3, M0-10; parallel with M2–M4)

| WP | Status | Task |
|---|---|---|
| **M5-1** | 🟡 Partial. Checked official Linux release metadata and CDN headers for 02.08.04.60. Isolated HTTPS fixture verified consent, installation, explicit update and preservation on wrong series or invalid archive. Official plugin use requires owner consent and device verification. | Plugin manager in the server: download / version / install the Bambu network plugin into the datadir (port of `GUI_App::download_plugin` logic), show the plugin's licence/consent the way desktop does, load it via `BBLNetworkPlugin`. |
| **M5-2** | 🟡 Partial. Per-printer Linux workers feed LAN callbacks to the event bus. Verified with a test library. Verify the official plugin on a printer. | Printer-agent host: `NetworkAgent` + Bambu printer agent in the server (port `BBLPrinterAgent`'s two GUI touch points, bucket B), callbacks → server event bus. |
| **M5-3** | 🟡 Partial. Revisioned field diffs include Wi-Fi, stage and speed. Duplicate suppression, reconnect and status changes verified over MQTT/TLS. Full desktop report coverage remains unverified. | Device state: reuse `DeviceCore` and port `MachineObject`'s report parsing (bucket B) into a server-side `PrinterState`, streamed to the client as JSON diffs. |
| **M5-4** | 🟡 Partial. Device supports saved LAN printers, certificate identification, manual setup and removal. SSDP discovery needs LAN verification. Check firmware restrictions. | Binding (LAN only): discovered printers (SSDP via the plugin) plus manual add (IP, serial, access code), stored in the datadir. Detect the printer's mode and firmware restrictions and explain any setting the user must change on the printer. |
| **M5-5** | 🟡 Partial. Ten native CLI cases matched executable commands, estimates and material use. The printer package check distinguishes editable models, preset metadata and thumbnails. Web checks labels, images, checksums and plate numbering. Verify Skip Object on a physical P2S. | Sliced-3MF export: produce `.gcode.3mf` per plate exactly as desktop (G-code, thumbnails from M2-7, slice_info, filament info). Golden test vs desktop/CLI output. |
| **M5-6** | 🟡 Partial. Reviewed FTPS print requests include bed type, nozzle checks, calibration and timelapse options. Verify actual firmware behavior and bed detection. | Print request: port the request-building parts of `PrintJob` / `SelectMachineDialog` (bucket B): upload, plate index, bed levelling, flow calibration, timelapse, vibration compensation, bed type check, nozzle check. |
| **M5-7** | 🟡 Partial. Single-plate AMS or external spool review, upload and start from the review dialog. Bambu start accepts a previous FAILED job with an explicit zero print error and reports individual blockers. Successful sends open Device after three seconds. Sync and mapping use tray presence independently of the remaining estimate. Chromium fixtures cover the desktop send layout, slot selection and segmented calibration controls. Selected plates upload sequentially with stale-slice protection. Verify hardware. | Client: "Print plate" dialog modelled on desktop's Send-to-printer dialog: printer picker, plate thumbnail, **filament → AMS slot mapping** (with colour/type matching from the printer's AMS state), options, progress of upload, errors in the desktop's wording. |
| **M5-8** | ✅ Done. FTPS upload tested with a fake server. Physical printer unverified. | "Send to printer" (upload to SD/storage without printing). |
| **M5-9** | 🟡 Partial. Synthetic A1 mini, X1C, P1P, P2S and H2C frames exercise the LAN monitor over MQTT/TLS, including duplicate reports. Loopback FTPS tested. Captured family reports remain unavailable. | **Model coverage without owning the printers:** a capability endpoint built from `resources/printers/*.json` via `DevConfigUtil`; a fixture set of recorded push reports per model family (the P2S from M0-10, others recorded by volunteers or built from the desktop's parsing tests); server tests that parse every fixture; and a small **fake Bambu printer** for CI and demos that replays fixtures over the same LAN protocol the plugin speaks (MQTT over TLS, FTPS upload). |
| **M5-10** | ✅ Done. A two-object Release slice preserved both assigned colours in the print plan. Browser checks cover a two-column picker with a full-width list, selecting loaded AMS trays above presets in the filament dropdown, preserving other rows, bulk sync, invalidation and Add/Remove filament. Removing an in-use slot offers a replacement across plates. Release API checks cover compatible preset visibility, reload, remapping painted faces and undo. | Manage material and colour assignments across Prepare, Preview and Device. Check that edits survive slicing and that print review shows the intended spool for every colour. Recheck assignments when trays change (M5-7, M6-3, M8-2). |

### M6 — Bambu: device monitor (depends on M5)

| WP | Status | Task |
|---|---|---|
| **M6-1** | 🟡 Partial. Status, Storage, Print jobs, Update and Assistant navigation, camera, job controls and recent-upload thumbnail lookup. Chromium verified print actions beside progress and colour-coded AMS cards with simulated reports. Verify name matching on hardware. | Device tab layout modelled on desktop's Device page: printer list, status card (progress, layer, remaining time, plate thumbnail), pause / resume / stop. |
| **M6-2** | 🟡 Partial. Temperature, fan, light, speed, jog, home and guarded 10 mm extrusion requests. Reported speed mode and active extruder routing for nozzle heat, extrusion and AMS changes. Verify multi-tool operation on hardware. | Controls: nozzle/bed/chamber temperatures, fans, light, speed profile, jog/home, extrude/retract. |
| **M6-3** | 🟡 Partial. Selectable trays, active spool, humidity, temperature, RFID refresh and preferences, automatic refill, tray edits, load/unload and remote drying use reported AMS data. Tested with simulated reports and commands. P2S live reports verified active A4, humidity, temperature and unset drying settings. Verify write operations on hardware. | AMS view: trays with colour/type/remaining, edit tray filament (`AMSMaterialsSetting` equivalent), load/unload, dryer controls where supported. |
| **M6-4** | 🟡 Partial. P2S RTSPS returned JPEG frames over HTTPS before and after idle shutdown. Verified P2S warm reopen, shutdown after 60 idle seconds and certificate reuse by a fresh worker. Mobile Chromium displayed live P2S frames through a test relay. Delayed startup and reconnect tested with synthetic JPEGs. Verify other models. | Camera (LAN only): proxy the printer's local stream to the browser, repackaged or transcoded server-side to something a browser plays (MJPEG first, WebRTC/HLS later). The stream type differs by model (RTSPS on some, a JPEG stream on others); pick it from the capability file, and confirm the P2S's in M0-10. Use the plugin's camera tools where needed. |
| **M6-5** | ✅ Done. HMS lookup and opt-in browser alerts while Device is open. | HMS errors and notifications from `resources/hms`, print-finished/failed notifications (browser notifications). |
| **M6-6** | 🟡 Partial. Managed FTPS browse, bounded download, MP4 playback and confirmed deletion. Compatible single-plate storage archives can be queued and rechecked for in-place starts. Verify on hardware. | Storage browser (SD card / internal storage over LAN: files, timelapses, reprint). |
| **M6-7** | 🟡 Partial. Firmware refresh, nozzle calibration history, inspection switches and sensitivity follow model capabilities and reports. Live P2S inspection reports verified. Check option writes and calibration replies on hardware. Firmware installation is unavailable. | Firmware info, calibration history (`CaliHistoryDialog`), print options (AI monitoring, first-layer inspection), each shown only when the model's capability file says it is supported. |
| **M6-8** | 🟡 Partial. Simulated LAN and browser tests cover queue ordering, restart recovery, storage reprint, outcomes and object selection. Verify on a physical printer. | Persistent manual Bambu queue and history, AMS review, usage estimates and interactive object skipping. |
| **M6-9** | 🟡 Partial. Subscription persistence, removal and key handling tested. External push delivery and physical printer transitions need verification. | Opt-in background print outcome alerts for monitored printers. |

### M7 — Other printers (Centauri Carbon 2 first, each WP independent)

| WP | Status | Task |
|---|---|---|
| **M7-1** | ✅ Done. Import desktop Moonraker PhysicalPrinter profiles, add, test, edit and remove saved connections. HTTPS simulator verified private key handling and ID retention. Edits require the same protocol, address and port to protect queued work. | Physical printer configs: reuse `PhysicalPrinter` presets (host type, URL, API key, CA file) from the datadir; CRUD + "test connection". |
| **M7-2** | 🟡 Partial. Moonraker HTTP multipart upload and separate start verified against a simulator. Other hosts remain. | PrintHost ports (bucket B): OctoPrint, Moonraker/Klipper, PrusaLink/PrusaConnect, Duet, Repetier, others as needed. Upload + start print, using `slic3r/Utils/Http.cpp` directly. |
| **M7-3** | ✅ Done. Moonraker setup searches via desktop Bonjour. Verified with synthetic multicast responses and Chromium. Requires multicast reachability from the server. | Discovery via Bonjour/mDNS (`Bonjour.cpp`, zero-touch). |
| **M7-4** | 🟡 Partial. Device embeds configured proxy origins. Verified HAProxy routing and isolated Chromium frames with a stand-in. Real printer UIs and their WebSocket streams remain unverified. | Device tab for these printers: embed the printer's own web UI (Mainsail/Fluidd/OctoPrint) as desktop does, through a server-side reverse proxy. |
| **M7-5** | 🟡 Partial. Native HTTP polling, printer state and typed controls verified against a simulator. Test with physical Klipper machines. | Moonraker native status via `OrcaPrinterAgent` / Moonraker agent. |
| **M7-6** | 🟡 Partial. Release simulator covers registration, default PLA selection, slicing, transfer, fan scaling, calibration, motion, tray commands, storage, history and rechecking Canvas after upload. Browser tests cover multicolor selection and starting from the review dialog. MJPEG tested with synthetic frames. Sliced G-code keeps a chosen print speed through filament changes, and CANVAS sync remembers each tray's preset. Verify firmware, actual mapping and physical operation on hardware. | Support the Elegoo Centauri Carbon 2 in the Web UI. Use the ECC2 profiles and the CC2 path in `src/slic3r/Utils/ElegooLink.cpp` as references. Verify profile selection, slicing, saved LAN connection, status, file transfer and print submission. Report simulated and physical checks separately. |
| **M7-7** | 🟡 Partial. Add printer supports Matrix sign-in through the desktop helper, refresh, disconnect and catalogs. One active browser tab provides CC2 monitoring, controls, storage, opt-in video, CANVAS mapping, signed single-plate transfer under 500 MiB and separate start confirmation. Release HTTPS simulator and browser mocks pass. Verify real account, firmware, camera, transfers, printing and Matrix notifications on hardware. | Offer Elegoo Cloud alongside LAN for CC2. Verify account disconnect and expiry, bound printers, status, controls, RTC camera, signed upload, CANVAS mapping and confirmed start. Check simultaneous Matrix notifications on hardware. |

### M8 — Advanced editing tools (depends on M2; each WP independent)

| WP | Status | Task | Core reused |
|---|---|---|---|
| **M8-1** | ✅ Done. Axis-aligned and tilted planes, pins and loose dowels. See M8-10 for joint and orientation controls. | Cut tool (planar + dowels/connectors) | `CutUtils` |
| **M8-2** | ✅ Done. See M8-10 for additional fill modes. | Painting: support/seam/fuzzy-skin/MMU brush & fill — client paints on a local copy of the triangle selector state, server applies strokes | `TriangleSelector`, `MultiMaterialSegmentation` (consider compiling `TriangleSelector` to WASM for brush latency) |
| **M8-3** | ✅ Done. Flat extrusion and curved surface projection, verified by slicing embossed text on a sphere. M8-10 adds font selection and text editing. | Text / SVG emboss | `Emboss`, `EmbossShape`, `TextConfiguration` |
| **M8-4** | ✅ Done. Includes three-point circles and perpendicular distance to a picked plane. | Measure | `Measure` |
| **M8-5** | ✅ Done | Simplify, mesh repair, boolean | libslic3r mesh ops |
| **M8-6** | ✅ Done. Adaptive and smoothing controls use the core layer profile functions. | Brim ears, variable layer height, support/seam previews | libslic3r |
| **M8-7** | ✅ Done. Flow, pressure advance, temperature and retraction. See M11-19 and M11-20 for additional tests. | Calibration menus (flow, PA, temp towers…) | port of `CalibUtils` generation (bucket B) |
| **M8-8** | ✅ Done. Align bounding boxes or mate two picked contacts with opposing face normals and an optional gap. | Assembly | AdvancedEdit |
| **M8-9** | ✅ Done. Edit up to eight independent additive height maps before baking. Verified layer switching in Chromium, preview and applied mesh equivalence, undo and slicing in Release. | Texture displacement | TextureDisplacement |
| **M8-10** | 🟡 Partial. Centered dovetail, square connectors, fit, orientation, retained halves, smart, bucket and area-limited fill, six font styles, text replacement, rotation, adaptive layers and smoothing. Multipart cuts support pins and dovetails with separate slicing settings. Includes server font selection, multicolor gap filling, paint transfer on union and fine cut adjustments. Verify on physical touch hardware. | Advanced editing controls | M8-1 through M8-6 |
| **M8-11** | ✅ Done. Release API copied a negative volume across projects and checked undo. Slice and Preview skip plates without printable instances. | Copy a single volume and filter disabled instances | ProjectService, Prepare |
| **M8-12** | 🟡 Partial. Verified project-local settings, repeated filament slots, flushing and wipe tower coordinates. Prime towers that overhang the bed or overlap an object or exclusion are repositioned per slice when space permits. Missing installed presets require explicit fallback. Verify additional desktop profile combinations. | Open editable projects with saved settings and add geometry separately. | ProjectService, PresetService |
| **M8-13** | ✅ Done. Verified temperature and pressure commands after reopening, preset undo and redo, and rejection of stale G-code. | Preserve web calibration recipes in project exports and include preset edits in history. | M8-7 |

### Desktop parity review

| Area | Desktop reference | Web coverage and gaps |
|---|---|---|
| Build plate | Plater sidebar, PlateSettingsDialog | Global surface selection, remembered printer defaults and local plate overrides are available (M11-1 and M11-2). |
| Preferences | Preferences, MainFrame | Preferences includes appearance, transform units, remembered size and tray resets and shortcut editing (M11-3 and M11-4). |
| Plugins | PluginsDialog, PluginResolver | The optional worker runs Pages and Script plugins. The desktop manager and Orca Cloud Plugin Hub are separate from the Bambu network installer (M11-11 through M11-15). |
| Application menus | MainFrame, BBLTopbar | Project creation, open, import, save, recent projects, undo, redo, tab navigation and languages. ZIP and profile imports, selective preset export and Troubleshoot Center are available. |
| Prepare | Plater, GUI_Factories, GLGizmosManager | Shared plate menu, object operations, transform and editing shortcuts. Copy, cut and paste across project tabs. See M8-8 and M8-9 for geometry limits. |
| Settings | Tab, PresetBundle | Generated field layout, printer setup, filament catalog, local overrides and user presets. Check vendor-specific conditions and preset migrations against desktop. |
| Preview | Preview, GCodeViewer | Layer and move controls, custom markers, sliced statistics, print and export actions. Desktop archive and toolpath comparisons remain under M1 and M5. |
| Send | SelectMachine, PrintJob | Plate review, material checks, calibration and upload-only Send and Send all. Hardware option handling and printer-specific errors need verification. |
| Device | StatusPanel, DeviceManager, supplied screenshots | Status, camera, controls, storage, firmware and HMS. Print jobs, storage reprint, calibration history and inspection controls need hardware coverage. |
| Workspace | MainFrame, project files | Browser project tabs, persistence, recovery and 3MF exchange. Reload linked files with browser permission or reselect files after a refresh. |

### M9 — Productization (ongoing from M2, finishing last)

| WP | Status | Task |
|---|---|---|
| **M9-1** | ✅ Done. First-run password setup, sign-in, change, disable and sign-out on desktop and phones. HTTP and WebSocket access uses 30-day sessions that survive restarts, strict cookies and origin checks. HTTPS proxy setup is documented. | Access: one password or token for the single user, secure cookie, CSRF and origin checks; HTTPS through a reverse proxy documented. Printer access codes and plugin tokens never reach the client. |
| **M9-2** | ✅ Done. Browser tests cover viewport-aligned tabs with expanded and collapsed sidebars, recent projects, rename, close, reopen, recovery history and 3MF downloads. Release tests verify automatic server saves, recovery after process termination and independent slicing with different project settings. | Multi-project tabs, recent projects, autosave/recovery (desktop "restore unsaved project" behaviour). |
| **M9-3** | ✅ Done. All 22 target languages cover 891 literal messages plus password errors. Machine translations await human review. Sensitive prompts include English. Chromium verified first-run labels and keyboard order on isolated 320 px pages, theme switching and translated navigation. The production login screen passed all 23 catalogs. | Dark mode, all languages, accessibility pass. |
| **M9-4** | 🟡 Partial. Standalone app manifest, install flow and offline retry page implemented. Large meshes decode in workers with progressive display meshes for dense parts. Compact indices, shared geometry with idle eviction and selection updates reduce rendering work. Verify on physical devices. | Performance: large models (decimated display meshes), many objects, low-end hardware; PWA install. |
| **M9-5** | 🟡 Partial. Docker, TrueNAS Compose and Unraid XML templates available. Validated Compose and XML locally. NAS runtime checks remain. The server can also be shown in a frame of the same origin (`--allow-same-origin-framing`) and the client built for a sub-path (`ORCA_BASE`), for use behind a reverse proxy; checked by the server tests and a browser test (`client/e2e/framing.spec.ts`). | Packaging: Docker (amd64 first, since the Bambu plugin decides the architecture; arm64 if and when it works), Unraid/TrueNAS templates. |
| **M9-6** | ✅ Done. [Design](../docs/HLSD/web-ui.md) and [user guide](README.md). | Docs: `docs/HLSD/web-ui.md` describing the design as it stands (per AGENTS.md), user guide. |
| **M9-7** | ✅ Done. See M11-11 through M11-15 for desktop installation, management and additional capabilities. Optional trusted Python worker supports installed modules and files, Pages, explicit Script execution, asynchronous callbacks, storage and versioned settings. Verified worker, Release relay and browser. Desktop GUI and device APIs are outside this worker. | Python plugins in the server (the Pages capability maps naturally to web). |
| **M9-8** | ✅ Done. German navigation checked at 1440, 1150, 960 and 390 px. | Increase spacing between Home, Prepare, Preview, Device and Project on desktop. Check that longer translated labels fit alongside Slice and Export, and preserve the compact phone and tablet layouts. |
| **M9-9** | ✅ Done. Dark surface pixels verified in Chromium at 2× scale in Prepare and Preview. | Match the supplied desktop dark palette for the build plate, sidebar and navigation while retaining the light palette. |

### M10 — Phones and touch

**The first mobile priority is slicing and printing on a phone (M10-4).** Start with a project and a plate,
check the printer, filament and process, slice, inspect the layers, then review and confirm the print.
Prepare and Preview can progress using M2–M4 while live Bambu delivery continues in M5.
Device monitoring follows that workflow and depends on M6.

Compare [three interactive concepts](client/public/phone.html) at `/phone.html` in the web UI.
All three use sample data. The live Canvas layout opens on `/prepare` and `/preview` up to
760 CSS pixels wide, or 1180 with a coarse pointer. It uses the project, slicing and print-review APIs with explicit confirmation.

| WP | Status | Task |
|---|---|---|
| **M10-4** | 🟡 Partial. Real imports, plate selection, slicing, toolpaths, export and print review work on phones and tablets. Preview has a dedicated summary. Verified matching export and isolated local queue output. Verify physical devices and printer destinations. | Phone layout of Prepare/Preview: simplified flow (open project → pick plate → slice → print), sliders usable with a thumb. |
| **M10-1** | 🟡 Partial. Touch layout includes printer selection, camera, controls, status, alerts, AMS and supported browser notifications. Verify on physical phones. | Phone layout of the Device tab after the slice and print workflow. Show status, camera, pause/stop, AMS and notifications. |
| **M10-2** | 🟡 Partial. Chromium touch tests cover bottom tabs, the Orca menu, labeled tools, in-canvas Undo, Redo, Slice and Export, a draggable Settings sheet with project tabs, the landscape tool rail, orbit, pan, zoom and reset. Tall phones with a 980px layout scale the controls. Physical device checks remain. | Tablet layout of Prepare/Preview: collapsible sidebar as a bottom sheet, larger touch targets, touch camera gestures (one-finger orbit, two-finger pan/pinch zoom, double-tap to fit). |
| **M10-3** | 🟡 Partial. Production meshes use touch handles, selectable rotation increments, numeric controls and undo. Compact landscape places controls beside the model. Check precision, Lay on Face and Cut on physical devices. | Touch gizmos: bigger handles, explicit mode switch instead of keyboard modifiers, numeric entry sheet. |
| **M10-5** | 🟡 Partial. Process, Filament and Printer pages retain searches across switches. Live height sliders use printer limits. Exact values and server validation remain available. Verify the on-screen keyboard and slider precision on physical devices. | Settings on phones: one page at a time, search-first. |

### M11 — Desktop compatibility

These gaps come from comparing desktop controls with the Web client and API on
`webui/main`. Priorities are suggested implementation order. Each row gives a
desktop reference, prerequisites and a check that can run without physical printers.
Keep the local workflow usable without Orca Cloud. Cloud checks can use a test account
or fixtures, with live service checks reported separately. No new printer integrations.

#### Build plates and preferences

| WP | Status | Priority | Task and acceptance check | Reference and dependencies |
|---|---|---|---|---|
| **M11-1** | ✅ Done. Release API and Chromium tests cover inheritance, stale slices, overrides, supported choices, the choice kept per printer across a printer switch and a server restart, and the CC2 send window preselecting the matching build plate (textured or smooth; other surfaces need a manual choice, and the choices survive Canvas updates). Verified locally: server and Chromium tests. | High | Add a global **Plate type** selector beside the printer in Prepare and in compact Settings. Use supported surfaces from the printer profile. Hide it on fixed beds. Show the effective surface on each plate. Change the global surface in a two-plate project and verify only the inheriting plate changes, stale slices cannot be sent and clearing the override restores inheritance. | [Plater.cpp](../src/slic3r/GUI/Plater.cpp), [PlateSettingsDialog](client/src/prepare/PlateSettingsDialog.tsx), M2-2, M3-5 |
| **M11-2** | ✅ Done. Release API verified independent workspaces, 3MF and review. Switched P2S to MyKlipper and back. Desktop and web P2S textured plate output matched all bed commands at 55 °C. | High | Remember the preferred surface per printer for new projects. Preserve supported project and plate choices on 3MF import. On printer change, identify unsupported surfaces and show the replacement before slicing. Verify two open projects stay independent, then compare bed temperatures, G-code, exported 3MF and print review with desktop. | Plater sidebar, PresetBundle project config, M11-1 |
| **M11-3** | ✅ Done. Chromium reopened one inch as 25.40 mm with an unchanged revision and no new slice. Reset clears remembered choices. Unsaved changes always prompt. | High | Add **Preferences** to the Orca menu. Include existing theme and language controls, metric and imperial display units and a reset for remembered project and preset prompts. Identify browser and project settings separately. Verify a dimension edited in inches reopens at the same physical size in millimetres and display changes alone leave the slice intact. | [Preferences.cpp](../src/slic3r/GUI/Preferences.cpp), [StatusBar](client/src/app/StatusBar.tsx), M9-2, M9-3 |
| **M11-4** | ✅ Done. Search generated bindings and edit file, history, clipboard, instance, transform, tool and camera shortcuts. Chromium verified conflicts, reload, typing and remapped move. Unavailable desktop commands are reference only. | Medium | Add a searchable shortcut reference and editor using the generated action list. Detect conflicts and browser-reserved bindings, restore defaults and show active keys in menus. Test a remapped command after reload and ensure typing in a field never invokes it. | Preferences keyboard page, M2-6, M11-3 |

#### Settings and presets

The [layout extractor](tools/tab_layout_overrides.json) already identifies the custom
widgets below. [SettingsTabs](client/src/settings/SettingsTabs.tsx) uses
specialized controls for these options. Verify each editor with a desktop preset
and compare the saved values after reopening in both applications.

| WP | Status | Priority | Task and acceptance check | Reference and dependencies |
|---|---|---|---|---|
| **M11-5** | ✅ Done. All and Set preserve missing names and conditions. Release API verified save as, discard and filtering on a MyKlipper nozzle change. | High | Add **All** and **Set…** pickers for compatible printers and processes. Preserve compatibility expressions and unavailable preset names unless explicitly removed. Verify filtering after a change, reset and save as. | Tab, `compatible_printers`, `compatible_prints`, M3-1 |
| **M11-6** | ✅ Done. Chromium checked insertion, reset and ordering. The desktop and web MyKlipper cube produced identical compensation settings and 6,864 matching extrusion commands. | Medium | Edit small-area infill flow compensation as extrusion length and flow factor rows. Support insertion, deletion and reset. Reject invalid or unordered data before saving and verify the resulting slice against desktop. | Tab, `small_area_infill_flow_compensation_model`, M3-1 |
| **M11-7** | ✅ Done. The saved ramming curve matched desktop serialization. Release API verified discard and independent original and saved filament values. | Medium | Edit filament ramming speed over time with a graph and accessible numeric inputs for the curve, line width and spacing. Verify cancel preserves the original parameters and only the selected filament changes on save. | TabFilament, `filament_ramming_parameters`, M3-1 |
| **M11-8** | ✅ Done. Chromium checked cancellation and single extruder transfer. A real spiral mode transfer prompted before changes and retained the edits on cancellation. | High | Extend Compare presets to select both sides independently and transfer checked differences into the editable target. Preview dependent changes, preserve unrelated edits and leave system presets untouched. Test a single extruder-specific value and a cancelled transfer. | [UnsavedChangesDialog.cpp](../src/slic3r/GUI/UnsavedChangesDialog.cpp), [PresetDialogs](client/src/prepare/PresetDialogs.tsx), M3-4 |
| **M11-9** | ✅ Done. Uses desktop detection, backup and migration. A legacy P2S fixture verified preview, stale rejection, original ZIP contents, printer restoration and a repeat run without duplicates. | High | Add **Migrate Filament Presets** for user profiles that lose printer compatibility after a profile update. Preview affected profiles, back up originals and report unresolved matches. Run migration twice on a legacy fixture without duplicating profiles. | MainFrame, `check_legacy_user_filament_presets`, M3-7 |
| **M11-10** | 🟡 Partial. Token-authenticated pull, preview, conflict copies and explicit non-overwriting imports implemented. Simulated interruption, cancellation and expiry tested. Verify with a consenting Orca Cloud account. | Medium | Add optional **Sync Presets** from Orca Cloud. Preview incoming changes and conflicts with unsaved edits. Verify a cancelled or interrupted pull leaves local presets intact and disconnecting retains local copies. | [MainFrame.cpp](../src/slic3r/GUI/MainFrame.cpp), M3-4, M11-12 |

#### Plugins

The [desktop Plugins dialog](../src/slic3r/GUI/PluginsDialog.cpp) supports local
installation and opens the [Orca Cloud Plugin Hub](https://cloud.orcaslicer.com/app/plugins/plugin-hub).
The [trusted worker](plugins/pages.py) runs operator-selected files. The optional
[extension manager](plugins/manager.py) runs browser installs in disposable containers. Keep installation opt-in and separate from M5-1. A local
Web UI password alone must not grant unrestricted code execution on the server.

| WP | Status | Priority | Task and acceptance check | Reference and dependencies |
|---|---|---|---|---|
| **M11-11** | ✅ Done. File → Plugins lists worker status, source, versions, capabilities and load failures. Tested failure isolation and redacted errors with a local worker and Chromium. | High | Add **File → Plugins** with installed versions, source, capabilities, worker status and load errors. Show a useful disabled state when no worker is configured. Verify a broken plugin cannot hide the remaining entries and diagnostics omit private paths and secrets. | PluginsDialog, M9-7 |
| **M11-12** | 🟡 Partial. Hub link, access-token login, subscription refresh, status reconciliation, unsubscribe and disconnect implemented. Expiry and offline local execution tested. Live account verification remains. | High | Connect **Browse plugins** to the official Hub. Add opt-in Orca Cloud sign-in, subscription refresh, unsubscribe and disconnect. Distinguish subscribed, installed, outdated and orphaned copies. Test expired sessions and offline use. Subscribing alone must never run code. | PluginsDialog, PluginResolver, M11-11 |
| **M11-13** | ✅ Done. Explicit operator socket and disposable Docker runners. Tested denied file and network access, permission rejection, timeout, restart, disable and private storage. | High | Define the operator-controlled execution boundary before enabling browser installs. Review declared permissions and dependencies before execution. Isolate plugin storage and processes from printer credentials and unrelated projects. Test denied access, permission revocation, timeouts and worker restart. | [Desktop permission design](../docs/HLSD/plugin-permissions.md), M9-7, M9-1 |
| **M11-14** | 🟡 Partial. Approved Python files and self-contained wheels, local lifecycle, configuration retention, version checks and rollback tested. Subscribed package review tested with simulated Cloud responses. Verify a live subscription download. | High | Install local Python files and wheels, then add subscribed packages when M11-12 is ready. Support enable, disable, update, reinstall, uninstall and configuration. Verify version checks, dependency failure rollback, explicit approval for new permissions and the choice to retain or remove settings. | PluginManager, PluginsDialog, M11-11, M11-13 |
| **M11-15** | ✅ Done. Desktop and web loaded the same read-only layer hook, texture and printer asset capabilities. Verified both assets, a hook reporting 75 layers and a disabled 3MF reopen and reslice. Supported hook scope is read-only posSlice. | Medium | Extend compatibility beyond Pages and Script to slicing hooks, textures and printer assets for existing profiles. Show unsupported capabilities before install. Compare a sample slicing hook and asset pack with desktop, including disabling the plugin and reopening the project. | Desktop plugin capabilities, M11-13, M11-14 |

#### Files, preview and calibration

| WP | Status | Priority | Task and acceptance check | Reference and dependencies |
|---|---|---|---|---|
| **M11-16** | ✅ Done. Desktop and web inspected the same 100-layer files. Estimates include preparation and waits. Checked malformed input, workspace isolation and sliced 3MF selection. | High | Add **Open G-code** for standalone inspection without a source project. Open plain G-code and select a plate from a sliced 3MF. Verify layers, moves and estimates against desktop. Reject corrupt files without altering the current workspace or sending commands. | MainFrame, GCodeViewer, M4-1, M4-4 |
| **M11-17** | ✅ Done. Release round trips covered two translated cubes, combined and individual STL and DRC, generic 3MF placement and stale revision rejection. Chromium verified ZIP download. | Medium | Add desktop mesh export choices for one combined STL or DRC, individual files and generic 3MF. Explain which project settings are lost. Reimport a transformed multi-object fixture and compare dimensions, placement and object counts. | MainFrame export menu, M2-8 |
| **M11-18** | ✅ Done. Compared a 100-layer desktop OBJ with the Web export. Both produced 221,089 vertices and 328,240 faces. Tests cover layer ranges, repeated moves and role visibility. | Medium | Export toolpaths as OBJ from Preview. Compare output geometry for a known layer range with desktop and disable export for stale or missing toolpaths. | MainFrame, GCodeViewer, M4-1 |
| **M11-19** | ✅ Done. Scaled VFA and volumetric tower tests produced 76 and 26 layers. Complete speed ramps matched desktop with the same MyKlipper profile. | High | Extend the existing calibration dialog with maximum volumetric flow and vertical fine artifact (VFA) tests. Validate ranges and generate separate plates. Check geometry, speed changes and G-code against desktop without starting a print. | MainFrame calibration menu, [CalibrationDialog](client/src/prepare/CalibrationDialog.tsx), M8-7 |
| **M11-20** | ✅ Done. Cornering, frequency and damping tower ranges and commands matched desktop at 501, 301 and 301 layers. Firmware gates tested. Physical tuning requires a printer. | Medium | Add cornering and input shaping frequency and damping tests, with the calibration guide available from the menu. Gate by supported firmware and compare generated parameters and commands against desktop. Keep real tuning measurements separate. | MainFrame, CalibUtils, M8-7 |
| **M11-21** | 🟡 Partial. Release server listed live Printables files and MakerWorld profiles. Opening a 3MF preserves its filament slots, colors and part assignments. Chromium verified public MakerWorld plate and Printables file thumbnails, per-file previews, selection, ZIP fallback, failure cleanup and simulated verification codes. Tested signed MakerWorld CDN and S3 downloads with fixtures and resumed import after simulated verification. Verify Thingiverse and authenticated downloads with authorized accounts on all three providers. | High | Paste a Thingiverse, Printables or MakerWorld link, optionally sign in, select models and open only those files together in a new project. Keep credentials out of persistent storage. | Project import, provider APIs |
| **M11-22** | ✅ Done. Mobile Chromium verified fixed page scale, form field sizing and independent canvas gestures. Browsers can override zoom limits for accessibility. | High | Prevent accidental mobile page zoom during touch and text entry while preserving 3D camera controls. | Mobile layout |
| **M11-23** | ✅ Done. Chromium verified accessible Home navigation, palette persistence, dark mode, translated tab widths and shortcut editing. | High | Use an icon for Home and group Orca, Bamboo and Elegoo theme choices with language and dark mode in Preferences. Keep browser settings independent of projects. | M11-3, M9-3 |

### Dependency overview

```
M0 (all parallel, M0-10 Bambu spike is critical path)
 └▶ M1 ──┬──▶ M2 ──▶ M8 (advanced tools)
         ├──▶ M3   (parallel with M2)
         ├──▶ M4   (needs M0-4/5 too)
         └──▶ M5 Bambu print ──▶ M6 Bambu monitor
                                   M7 other printers: after M1, Centauri Carbon 2 first
 M9 productization runs alongside from M2 onward
 M10 phone slicing and preview after M2–M4, print delivery with M5, monitoring with M6
 M11 desktop compatibility extends existing features, with dependencies per row
```

**Shortest path to something you can use:** M0 → M1 → M5 (with a bare-bones Prepare view from M2-1/M2-2) lets you
open a project made on the desktop, slice it in the browser and send it to the Bambu printer. Everything else
then fills in towards desktop parity.

---

## 7. How agents should pick up work

Read [AGENTS.md](AGENTS.md) for local verification and update the affected §6 rows with each change.

- One WP per branch/PR. PR title starts with the WP id (`[M2-3] Arrange and orient ops`).
- Every WP PR states: which upstream files it reuses (bucket A), ports (bucket B, with `upstream-watch.json`
  entries) or patches (bucket C, with a `CORE_PATCHES.md` entry and justification).
- Server WPs ship Catch2 tests under `webui/tests/server`; slicing-affecting WPs extend the golden test set.
- Client WPs ship Playwright tests and, for visual parity, a screenshot next to the matching desktop reference.
- Protocol changes go through `webui/protocol/` first (a small PR), so client and server agents can work against
  the contract in parallel; the client can use a mock server generated from `openapi.yaml`.
- UI strings use the **exact desktop msgids** so the existing `.po` translations apply; new strings follow the
  translatable-string rules in `AGENTS.md`.

### Touch-ready rules (apply to every client WP from M0 on)

The phone layout ships in M10, but nothing built before it may block it:

- Use Pointer Events everywhere (never mouse-only events); every drag works with one pointer.
- Nothing is reachable only by hover, right-click or a keyboard modifier: each has a visible alternative (a button,
  a long-press menu, a mode toggle).
- Layout is built from responsive primitives (CSS grid/flex, container queries); no fixed pixel widths for panels.
  Sidebar, object list and settings must be able to render as a bottom sheet or full-screen page.
- Interactive targets are at least 24 px now and sized through one token, so M10 can raise them to 44 px.
- The camera controller and gizmos take input through one abstraction, so touch gestures plug in later.
- Data flows (state, API calls) are independent of layout, so a phone layout reuses them unchanged.

---

## 8. Risks and open questions

| Risk | Mitigation |
|---|---|
| Tab layout extractor breaks on new constructs | Hard-fail in CI with a clear list; extractor has a small manual-override file. |
| ConfigManipulation / PrintHost ports drift | `upstream-watch.json` hashes + CI; keep ports small and mechanical. Consider upstream PRs that split pure logic out of the wx code — this would turn bucket B into bucket A over time. |
| Orca-specific libvgcode features (shadows, translucency) may not work in WebGL2 | M0-4 spike checks this first; fall back to disabling those features in the web build. |
| Painting latency over the network | Run `TriangleSelector` in WASM client-side, sync strokes to server. |
| The Bambu network plugin is proprietary, downloaded at runtime, and only built for some OS/CPU combinations | Server image targets Linux x86-64. M0-10 verifies headless loading early. The user accepts its licence on first use, as on desktop. |
| Bambu firmware may restrict third-party LAN control (authorization/Developer mode) | M0-10 records what works on the P2S per mode; M5-4 detects the mode and guides the user. Fallback: a plugin-free LAN path (MQTT over TLS on port 8883 + FTPS upload, using the existing async_mqtt dependency), which needs the printer in Developer mode. |
| Only one physical printer (P2S) to test against | Capability-file driven UI, recorded report fixtures and the fake printer (M5-9); ask other owners to run a "record reports" mode of the server and share fixtures. |
| `MachineObject` parsing is large and changes often upstream | Port in small pieces with `upstream-watch.json` hashes; long-term, propose an upstream split of parsing from wx code. |
| Server must be on printer LAN; Docker networking | Document `network_mode: host`; discovery optional. |
| Memory per open project (big 3MFs, many plates) | Per-session limits, eviction of idle sessions to disk. |
| Large G-code files in the browser | Chunked streaming + libvgcode's reduced-detail modes. |

Still open: nothing blocking. M0-10 will answer the firmware/mode questions on the P2S.
