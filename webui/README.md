# OrcaSlicer web UI

A browser UI for OrcaSlicer backed by `orca-server`, a headless server that links libslic3r. The
plan, and the rules for keeping upstream merges easy, are in [ROADMAP.md](ROADMAP.md). Changes this
folder needs elsewhere in the tree are listed in [CORE_PATCHES.md](CORE_PATCHES.md).

## Build

`orca-server` is built by the main CMake project with `ORCA_BUILD_WEBUI=ON`. It needs only
libslic3r, so the GUI can be left out. With the dependencies built as for the desktop app
(`./build_linux.sh -ud` on Linux):

```bash
cmake -S . -B build -G "Ninja Multi-Config" -DSLIC3R_GUI=OFF -DORCA_BUILD_WEBUI=ON -DORCA_BUILD_WEBUI_TESTS=ON
cmake --build build --config Release --target orca-server webui_schema_dump webui_toolpath_dump \
    webui_server_tests webui_schema_tests webui_toolpaths_tests webui_toolpath_export_tests
```

Instead of building the dependencies, a Linux x64 machine can fetch the ones CI built:
`webui-deps.yml` publishes them, once per version of `deps/`, as the pre-release
`webui-deps-linux-<hash>` with the asset `OrcaSlicer_dep-linux-x64.tar.zst`.
`webui/tools/local_build.sh` fetches the newest one into `deps/build/`, configures `build-webui/` with
clang as CI does, builds the server and its tests (incrementally after the first time) and runs the
tests; `webui/tools/local_build.sh <targets>` builds only those targets.

`ORCA_BUILD_WEBUI_TESTS` follows `BUILD_TESTS` unless set. `webui_server_tests` link only the HTTP
layer, the event bus and the job registry, not libslic3r; `webui_schema_tests` check the schema against libslic3r; `webui_toolpaths_tests` the toolpath format
([protocol/binary.md](protocol/binary.md)), and `webui_toolpath_export_tests` the toolpaths of a slice.

```bash
ctest --test-dir build/webui -C Release --output-on-failure
```

## Run

### With Docker

To build the image from this source tree, from the repository's root:

```bash
docker build -f webui/docker/Dockerfile.build -t orca-web .
docker run --rm -p 8080:8080 -v orca-web-data:/data orca-web
```

The first build compiles OrcaSlicer's dependencies, which takes an hour or more; Docker keeps them,
and rebuilds them only when `deps/` changes. The steps are in
[docker/Dockerfile.build](docker/Dockerfile.build).

CI builds an image of `orca-server` with the client and the resources on every push of `webui/`.
On `webui/main` it is pushed to `ghcr.io/<owner>/orcaslicer-webui:main`; every run also keeps it for
a week as the artifact `orca-web-image` (Actions page of the run):

```bash
zstd -dc orca-web-image.tar.zst | docker load
docker run --rm -p 8080:8080 -v orca-web-data:/data orca-web:ci
```

Then open <http://localhost:8080>. The image is described in [docker/Dockerfile](docker/Dockerfile).

### From a build

```bash
build/webui/server/Release/orca-server --datadir ~/orca-web-data
```

Then open <http://127.0.0.1:8080>. Options (`orca-server --help`):

| Option | Default |
|---|---|
| `--listen host:port` | `127.0.0.1:8080`. The server has no login yet (M9-1), so listen on other addresses only on a network you trust. |
| `--datadir dir` | `OrcaSlicer-web` in the per-user config directory (`~/.config` on Linux, `%APPDATA%` on Windows). It has the desktop's datadir layout, so it can also point at the desktop's datadir, but not while the desktop app is running. |
| `--resources dir` | `resources` beside the binary's directory, else the source tree's. |
| `--bambu-monitor file` | Read-only LAN reports for one Bambu printer using MQTT over TLS. Disabled by default. |
| `--bambu-storage file` | Private JSON configuration for a single Bambu LAN FTPS destination. Disabled by default. |
| `--bambu-replay file` | Read a local JSON fixture to simulate Bambu status reports. Off by default. |
| `--print-queue dir` | Existing directory watched by a local G-code print service. Disabled by default. |
| `--www dir` | `www` beside the binary: the web client. The build copies `server/www`, a placeholder page, there; pass `--www webui/client/dist` to serve the client's build ([client/README.md](client/README.md)). |
| `--http-threads n`, `--loglevel 0-5` | `2`, `3` (info) |

### Offline Bambu testing

From the repository root, add `--bambu-replay webui/tests/server/fixtures/bambu/p2s.json`
to the server command. The synthetic P2S reports simulate a print in ten seconds. Replay runs
once, keeps the final snapshot and never sends printer commands. This exercises the server
after decoding a report. It does not exercise the LAN transport, plugin or printer firmware.

- `GET /api/v1/bambu/models` lists the bundled models. Use the ID for lookups because multiple
  variants may have the same display name.
- `GET /api/v1/bambu/models/N7` returns the P2S capability file. The baseline is under
  `00.00.00.00`. Other version keys are firmware overrides.
- `GET /api/v1/bambu/devices` returns the current snapshot. Follow
  [status events](protocol/events.md#bambu-printers) for updates.
- `GET /api/v1/bambu/plugin` lists the desktop's supported plugin versions and matching
  library filenames in the data directory's `plugins/` folder. This check does not download,
  verify or load a library.

### Monitor a LAN printer

Use `--bambu-monitor /private/printer.json` with the same private file format as
[printer storage](#send-to-printer-storage). The monitor is independent of upload
permission. Specify both flags to enable both features. Choose one status source,
either LAN monitoring or replay. The API has no login, so limit access to trusted users.

Open **Device** for a read-only view. The server verifies the printer certificate
against the configured CA and serial before subscribing to the printer's report topic.
It connects to the configured IPv4 address on port 8883 (optional integer `mqtt_port`).
It sends no printer commands. Firmware must allow local MQTT and publish status reports
without a request. Missing values stay unknown. OTA firmware versions appear when
reported. HMS descriptions use the bundled English catalog for the serial prefix
when available. The monitor clears its snapshot on disconnect and retries after
five seconds. A refused login or subscription requires a configuration or permission
change and a server restart. On 90 seconds of silence the server reconnects.

Run `python3 webui/tests/project/test_lan_monitor.py` against the built server
with the OpenSSL CLI available. The tests use a temporary loopback MQTT broker,
a test certificate and synthetic reports. Physical LAN firmware behavior is unverified.

### Monitor a simulation

Open **Device** while replaying the P2S example. The monitor shows progress, remaining
time, layer, temperatures and loaded AMS trays. **Pause**, **Resume**, **Stop** and
**Restart simulation** affect the shared server replay only. A stale revision is rejected.
Restart replaces the entire state. Opt in to browser notifications on the Device page
in a secure context to receive finish or failure alerts while the page is open.

The synthetic `webui/tests/server/fixtures/bambu/p1p.json` exercises a failure and
an HMS message. A fixture may specify a three-character `hms_catalog` for descriptions
from the bundled English catalog. Unknown messages retain their hexadecimal codes.
These examples are synthetic and do not establish device or firmware compatibility.
The network plugin panel lists local files only.

### Check AMS assignments

With LAN monitoring enabled, choose **Check AMS** in **Print plate** or **Print all**.
The server compares the current slice with the monitored model, nozzle and loaded
spools. This is a read-only check. No command, file or job is sent to the printer.
A changed nozzle, changed inventory or lost connection clears the result.
If the printer has not reported its nozzle or the slice uses multiple nozzles, the
dialog warns that nozzle size could not be verified. Storage and queue are separate
destinations and do not receive these assignments.

With the P2S replay running, slice a plate using the Bambu Lab P2S profile. Open **Print plate**
or **Print all** and choose **Simulation** if the server also has a print queue. The fixture
reports two PLA spools, one PETG spool and an empty bay. The dialog suggests loaded spools of
the same material, preferring exact color matches. It flags different colors and lets you
override the suggestions. Filaments on the same plate need distinct slots. Different plates
can reuse a spool.

The check uses the model's baseline capabilities for bed leveling, flow calibration
and timelapse. Calibration defaults to **Auto** where supported and **Off** otherwise.
Timelapse starts off. Settings apply to every selected plate. Changing a setting clears
the verification result. The check returns the one-based archive plate index and desktop
calibration modes (0 for off, 1 for on, 2 for auto). It cannot verify firmware overrides
or available recording storage.

**Check mapping** compares the reviewed plan and tray inventory with the server's current
state and shows the assignments for each plate. When a supported nozzle diameter
is reported, a mismatch with a single-nozzle slice blocks verification. The simulation never creates a print job or
writes to the queue. The separate **Print queue** destination still submits plain G-code,
without simulated AMS assignments. The remaining percentages are estimates from the fixture.
This check does not verify that a spool contains enough material to finish the job.

### Send to printer storage

Start the server with `--bambu-storage /private/printer.json` only on a trusted network.
The server has no login. Anyone with API access can upload to the configured printer.
Keep this file outside the web root and source tree, owner-only (mode 0600 on Linux).

```json
{
  "name": "Studio P2S",
  "model_id": "N7",
  "serial": "PRINTERSERIAL",
  "ip": "192.168.1.40",
  "access_code": "REPLACE",
  "ca_file": "printer-ca.pem"
}
```

Use a trusted PEM certificate authority for the printer, relative to the configuration file
or absolute. The printer must accept implicit FTPS (default port 990, optional integer
`port`), present a valid certificate for its serial and support protected passive transfers
and rename. The server connects directly to the configured IPv4 address. It checks the
certificate and serial on connection. The browser only sees the destination label.

Slice one plate with a matching printer model. Open **Print plate**, choose **Printer storage**
and press **Send to printer**. The server generates the reviewed G-code 3MF and uploads it
under a unique name. No start command is sent. The dialog shows progress, cancellation
and the final filename. Closing the dialog leaves the job running. An interrupted transfer
may leave a .part file on the printer. **Print all** does not offer storage upload.

In **Device**, choose **Print files** to list .3mf and .gcode files in the storage
root, or **Timelapses** for .mp4 and .avi names inside the timelapse folder. The
printer must support FTPS directory listings (NLST). No listing is requested until
you select a folder. **Refresh** reads it again and the filter searches the loaded
names locally. Filenames are visible in job results to other connected clients.
The browser lists names only. Playback, deletion and reprinting are unavailable.

The offline archive test uses Python and the OpenSSL CLI to run a temporary loopback FTPS
receiver and compare the uploaded archive with the downloaded export. Physical printer
firmware compatibility remains unverified.

### Export a sliced plate

After slicing, choose **Export plate sliced file** from the print menu, then press the button
to download a `.gcode.3mf`. The server uses OrcaSlicer's 3MF writer and keeps the original
plate number. Only the chosen plate's G-code is included. Each archive contains slice and
filament information, first-layer bounds, a checksum and two sizes of thumbnail. The browser
uploads an offscreen render of printable parts before slicing. G-code uses the printer profile's
thumbnail sizes and formats. Without an upload the server renders the sliced archive thumbnail
from the part meshes and their assigned colors.
Painted regions and filament changes are not represented in this thumbnail.

The first export starts an `export_3mf` job. Further exports of the same slice reuse the file.
Changing the model, plate codes or preset invalidates the corresponding download. Export
does not send a command to a printer.

To exercise the API after building `orca-server`, run
`python3 webui/tests/project/test_sliced_archive.py` from the repository root. Set
`ORCA_SERVER_BIN` for a non-default build location. The test starts an isolated loopback
server, selects the bundled P2S profile and checks two plates. No printer or plugin is needed.

### Print queue

To enable **Print plate** and **Print all**, pass `--print-queue /path/to/queue` and configure a
compatible local print service to watch that directory. Keep it outside the web root and restrict
server access to trusted operators. Anyone with server access can submit G-code. The server has no
login yet.

Each confirmation publishes one `batch-<id>/` directory after all files have been copied and the
reviewed slices rechecked. Ignore hidden staging directories. Read `manifest.json` and process
`items` in order. Each item has a zero-based `plate` and a relative `file` such as `plate-1.gcode`.
Print all skips empty plates and blocks the whole batch if a required slice is missing, stale or
unprintable.

Queued means the batch is available on disk. The external service must check printer compatibility,
coordinate bed clearing between plates, track completion and archive processed batches. This
interface accepts printers served by a G-code queue. Native Bambu delivery with sliced 3MF is part
of M5.

## Install on a phone or desktop

Serve the web UI at the root of a trusted HTTPS origin. Localhost also works for development.
The server has no login yet, so keep it on a trusted network. On **Home**, use **Install app**
when the browser offers it. In Safari on iPhone or iPad, use **Share → Add to Home Screen**.
On Android, use the browser's **Install app** or **Add to Home screen** menu.

The installed app opens **Home** in its own window. It still needs the server for preparing,
slicing and printing. The production service worker shows a retry page if the server is
unreachable on launch. It does not cache requests, model files or printer responses.
Browser profiles and installed apps can have separate storage. Download important projects
before changing browser, device or server address.

## Prepare and Preview on phones and tablets

Open `/prepare` to work on the server project. The touch layout activates up to
760 CSS pixels wide on any screen and up to 1180 pixels when a coarse pointer
such as a touchscreen is available. Tall portrait touchscreens that report a
tablet width (for example, a 980px browser layout on a phone) scale the controls
to fit a 390px layout. In landscape on a phone, swipe vertically
through the toolbar at the left. The active tool's numeric panel sits to the right.
In portrait, the numeric controls sit below the model.

Tap the OrcaSlicer **Menu** at the top left to change language or theme,
read notifications or check autosave status. In Prepare, swipe through the
labeled tools beside the menu. **Undo** and **Redo** sit on the canvas in
Prepare and Preview. Autosave runs in the background. A save failure or
an active job with a **Cancel** button appears above the bottom controls.

The bottom row contains Home, Prepare, Preview, Device and Project.
In Prepare and Preview, swipe up on the **Settings** handle above the tabs
or tap it to open the form. Pull the handle down or tap **Done** to close it.
The two teal icons on the canvas open action sheets. Tap the stacked layers
(**Slice**) to choose **Slice plate** or **Slice all**. The arrow leaving the
tray (**Export**) offers file downloads and print review. In Prepare these
icons sit beside Pan. When editing in a short, narrow landscape view, they
move below the plate thumbnails to keep the gizmos accessible.

Use **Open** for a 3MF project or **Add** for a model. Select the plate from the
thumbnails. Tap a model to bring Move, Rotate, Scale, Lay flat and Cut to the front
of the scrolling toolbar. Drag the colored handles or use the numeric panel. Rotation
snaps the turn from the start of each drag to 15° by default. Choose Free, 5°, 15°,
30°, 45° or 90°. The absolute and relative fields accept precise angles.

Drag empty space to orbit. Pan and zoom with two fingers or use the four-arrow button
to pan one-handed. **Reset view** fits the plates and looks down from a higher
angle on narrow portrait screens. Prepare and Preview share the camera.

**Settings** opens on Process in Prepare. Switch to Filament or Printer and back
without losing your process search. In Preview, Settings opens on Summary with
slice warnings, estimates and material use. The layer height and first layer
sliders use the active printer profile's lowest minimum and highest maximum
across extruders, with 0.04 and 0.4 mm as fallbacks. Exact inputs and server
validation remain available. Infill runs from 0 to 40% with one extra stop for
100%. Use the text box for intermediate or more precise values. Preset validation and
the Simple, Advanced and Expert modes work as on desktop.

**Slice plate** opens the real toolpath preview. Expand the legend to inspect colors
and use the sliders for layers and moves. Tap **Export** and choose **Print plate**
to review the destination and warnings. Submission requires a separate confirmation and a
configured destination. A queued file or storage upload does not confirm a printer
started.

### Device on touchscreens

Open `/device` for progress, temperatures, printer alerts and reported AMS slots.
When multiple printers are available, swipe the printer list to switch between
them. The LAN monitor is read-only. Pause, resume and stop operate on simulation
data only. Browser notifications require a supported secure context and consent.

## Phone prototypes

Open `/phone.html` on the web UI server. The desktop comparison shows all three designs.
On a phone, switch concepts using the top bar. Each keeps its own choices until you reload.

- **Canvas** (`/phone.html#canvas`) keeps the plate visible. Drag the model to rotate it and tap a setting to change it.
- **Guided** (`/phone.html#guided`) walks through plate selection, settings and preview.
- **Batch** (`/phone.html#batch`) applies shared settings to selected plates. Review each plate with the plate picker.

Open **Explore Canvas** (`/phone.html?canvas`) for six independent starting points. On a
phone the top menu switches examples. To carry settings through a single example, start in
Prepare, use the toolbar above the plate, then use the filament and process rows.
Tap **Slice plate** to scrub layers, switch between filament and speed, and review the print.
The speed colors and cost ($20/kg) are illustrative.

Open `/phone.html?tools` for the five model tools and a cut result. In Prepare, dragging
orbits the camera. With a tool selected, drag empty plate space to orbit.
Pan with two fingers or enable **Pan camera** and drag with one finger. Pinch to zoom
around the midpoint of your fingers. A mouse supports Shift-drag to pan and the wheel
to zoom. Each plate keeps its own view across edits and tool changes. Double-tap empty
space or tap **Reset view** to fit the model again.

Tap a handle
to focus its exact value or use the arrow keys on a focused handle.

- **Move** uses X and Y arrows for one-axis moves. Drag the model to move freely on the bed.
- **Rotate** uses red X, green Y and blue Z rings. Drag a ring or its labeled handle to
  rotate around that axis. Drag the model itself to rotate around X and Z together.
  **Snap** defaults to 15°. Choose Free, 5°, 15°, 30°, 45° or 90° for drags and arrow keys.
  Tick marks on the active ring show the stops. The snap interval applies to absolute angles.
  Changing intervals leaves the model in place, and typed angles always keep their exact value.
- **Scale** uses square handles. Uncheck uniform scaling to resize one axis at a time.
- **Lay flat** aligns a tapped triangle's normal downward, then lowers the model onto the bed.
  Base, Rim and Side provide quick orientations. Curved surfaces can touch at another point.
- **Cut** uses a blue height handle to move the horizontal plane. Keep the lower part, upper part or
  both. Apply the cut before changing tools. The demo clips the display and estimates material
  by height. It does not generate printable meshes or check whether both parts fit.

Done or Apply cut keeps edits for this plate until you reload or switch projects. Cancel
discards the current edit. The demo supports one cut per sample, with both pieces sharing
the same transform.

Compare **Simple**, **Advanced** and **Expert** at `/phone.html?modes`. Within one phone,
use the tabs under the model to change mode while keeping edits. Simple has preset shortcuts.
Advanced opens Quick settings with sliders and precise input. Use the category menu or search
for other fields. Expert includes the remaining non-developer process settings. Tap the chevron
to expand the editor or the orange arrow to reset a changed value.

Sliders use common ranges for a sample 0.4 mm nozzle. Layer height spans 0.04–0.40 mm.
Sparse infill runs from 0 to 40% in whole percentages, then jumps to 100%. Tap **100%**
for solid infill. Type a custom value such as 65% to keep it without stretching the slider.
These ranges are editing shortcuts. The number field still accepts the schema's range.

The demo reads an offline snapshot of the six print pages. To refresh it, save the local server's
`GET /api/v1/schema/config` response and run `python3 webui/tools/phone_process.py path/to/config.json`
from the repository root after generating the client layout. The demo uses one set of values per
sample project, with text editors for complex fields. It checks numeric bounds but does not apply
printer-specific constraints or dependencies between settings. Only layer height, infill, walls
and support affect the simulated process estimates.

Tap the project name to switch sample files. Try changing the layer height, scrubbing the preview
and selecting an AMS slot before confirming. The models, layer views, estimates and print actions
are simulated. The prototype never uploads a file, requests a slice or contacts a printer.

## Preparing and saving projects

**Home** and **Project** list the projects in server memory. Continue one, switch to another
or start a **New project**. A server restart clears that list. Use **Recovery copies** to
restore an editable 3MF into a new project without replacing the open one. Check the active
presets before slicing. Recovery does not resume a print, restore undo history or apply the
archive's global presets.

After a nonempty project loads or changes, the client waits about two seconds for edits
to settle and requests a 3MF. **Autosaved** means the browser finished storing it in
IndexedDB. Tap the status to see recent copies. Edits replace the current page's copy for
that project. A reload can create another copy. This browser retains up to ten copies for
this origin, newest first. Use **×** and **Delete copy** to remove one. A failed save keeps the
previous copy and offers **Retry**. Closing before autosave completes can lose recent edits.
Site data can be cleared or evicted, and other users of this browser profile can see the copies.
Use **Save Project** for durable files.

Use **Open Project** (Ctrl+O) to open an editable 3MF in a new project. **Add** imports
models into the current project. **Save Project** (Ctrl+S) downloads a 3MF you can edit
before slicing. On macOS use Command. The download includes the current print settings,
plate layout, names, locks, part transforms, plate overrides and layer markers. Opening it
in the web UI keeps the server's active printer, filament and process presets. Check those
presets before slicing, particularly if the bed dimensions differ.

Use the cube or **View** list at the bottom right for axis views. Switch between perspective
and orthographic projection there. The canvas uses bundled vendor bed assets where available.
The grid and printable surface stay above the bed model as you orbit the camera.
Hover over a model to highlight it. Drag on the bed to move it, or use M for axis handles,
R for rotation, S for scaling and F to lay a face on the bed. The status bar's **Notifications**
panel shows recent jobs, warnings and errors.

To include a desktop round trip in the archive tests, set `ORCA_DESKTOP_BIN` to an absolute
path to an OrcaSlicer executable with `--inspect-mesh` and `--export-3mf`. Run
`python3 webui/tests/project/test_sliced_archive.py` from the repository root.
The test compares world bounds in the desktop executable, then reimports its export and
compares object names, plate assignments and transforms. It passes `--allow-newer-file`
so a stable desktop release can read the development branch's files.

## Advanced editing in Prepare

Select one object and click its tool in the plate toolbar. The controls open over the
plate, and the camera stays where you left it. Drag empty space to orbit, right-drag to
pan and scroll to zoom. Cut and painting temporarily isolate the active part. For
multi-part models, choose the part in the panel. The first instance is the editing
reference and changes to a part affect all its instances. Applying a change creates
one undo step. Escape or clicking the active tool again cancels the pending edit.

- **Measure** shows the part dimensions. Click two points for distance and XYZ differences,
  or a third for the angle at the second point. Enable vertex snapping for exact corners.
- **Cut** takes a single part with one instance. Choose X, Y or Z and the distance from the
  part's minimum on that axis, or drag the model to move the plane. Choose **Add connectors**
  and click to project connector centers onto the plane. Each click
  uses the current radius, insertion depth and dowel setting. A fixed pin stays on the lower
  piece. A loose dowel prints separately and has a socket in each piece. Socket clearance
  is 0.15 mm radially. Check the resulting placement and arrange the plate if needed.
- The **Support painting**, **Seam painting**, **Fuzzy skin painting** and **Color painting**
  tools preview their assignments on the part. The brush splits
  triangles by default. Turn off splitting to paint whole triangles, or use Fill for a
  connected flat surface. Green enforces and red blocks. Apply before changing channels.
  Reopen the tool to inspect the saved facets. Slice the plate to check the resulting paths.
- **Text / SVG emboss** adds raised text or SVG artwork on the plane of a clicked face. Engrave adds
  a negative volume. Text uses the bundled HarmonyOS Sans font. SVG input is limited to 256 KiB.
- **Mesh operations** can simplify to a target triangle count or repair a part. Union, Difference and
  Intersection use another volume in the same object and consume that volume on success.
- **Brim ears** projects clicks to the bed. Set the radius before placing each ear.
- **Variable layer height** interpolates between rows in ascending Z order using the first nozzle's
  layer height limits. Clear the rows and apply to return to the preset.

**Calibration** in the plate toolbar creates a separate plate on a flat-bed printer. Flow
rate has two passes. Pressure advance, temperature and retraction towers use filament 1.
Keep a tower alone on its plate. Temperature steps are 5 °C and must stay within the
filament's range. Slice the new plate and inspect the preview before printing.

## Layout

| Path | What |
|---|---|
| `server/main.cpp` | Options, libslic3r directory set-up, start and stop. |
| `server/http/` | HTTP front on Boost.Beast: API routes under `/api/` (with `{name}` path parameters), WebSocket endpoints, static files for everything else. No libslic3r. |
| `server/events/` | The event bus at `/api/v1/events` and the job registry at `/api/v1/jobs` ([protocol/events.md](protocol/events.md)). No libslic3r. |
| `server/schema/` | The settings schema built from libslic3r's option table ([protocol/config-schema.md](protocol/config-schema.md)). |
| `server/services/` | API endpoints: `GET /api/v1/health` (version, number of settings libslic3r knows), `GET /api/v1/schema/config`. |
| `server/www/` | Placeholder page, served when no client build is given. |
| `client/` | The browser client ([client/README.md](client/README.md)). |
| `protocol/` | The formats the server and client share; `openapi.yaml` describes the REST API. |
| `tools/tab_layout_extract.py` | Writes the desktop's settings tab layout to `tab-layout.json` ([protocol/tab-layout.md](protocol/tab-layout.md)). `tab_layout_overrides.json` lists the statements it skips and the custom widgets. Tests: `python3 -m unittest discover -s webui/tools/tests`. |
| `tools/po2json.py` | Converts the desktop's `.po` catalogs to JSON for the client ([protocol/i18n.md](protocol/i18n.md)). |
| `tools/theme_extract.py`, `theme_tokens.json` | The desktop's light and dark colours as CSS variables for the client. |
| `tools/icons_build.py` | The desktop's icons and their per-theme colour replacements for the client. |
| `tools/upstream_watch.py`, `upstream-watch.json` | Checks the ports in `server/ported/` against the upstream files they copy ([server/ported/README.md](server/ported/README.md)). |
| `tools/sync-upstream.sh` | Merges an upstream ref and checks the web UI on the result; see [Upstream merges](#upstream-merges). |
| `server/toolpaths/` | A slice's toolpaths for the client's viewer, converted by the desktop preview's own code (`src/slic3r/GUI/LibVGCode/LibVGCodeWrapper.cpp`, compiled unmodified). |
| `server/ported/` | Upstream logic the server copies from GUI code ([server/ported/README.md](server/ported/README.md)). |
| `tools/toolpath_dump/` | `toolpath_dump INPUT OUTPUT`: the toolpaths of a G-code file, or of a mesh it slices with the default settings, in the wire format; the libvgcode demo page opens the result. |
| `tools/schema_dump/` | Writes the settings schema to a file; target `webui_config_schema` writes `<build>/webui/config-schema.json`. |
| `common/toolpaths/` | The toolpath wire format, shared by the server and the WebAssembly viewer ([protocol/binary.md](protocol/binary.md)). |
| `wasm/vgcode/` | libvgcode built with Emscripten, its JavaScript binding and a demo page ([wasm/vgcode/README.md](wasm/vgcode/README.md)). |
\1

## Upstream merges

`webui/tools/sync-upstream.sh` merges an upstream OrcaSlicer ref into the current branch, then
builds `orca-server`, regenerates everything the web UI takes from the desktop (tab layout,
catalogs, theme, icons, settings schema), checks the ported files, and runs the server's, the
tools' and the client's tests. Every check runs even when one fails, and the merge is committed
only when all pass:

```bash
webui/tools/sync-upstream.sh --ref v2.4.0 --build-dir build
```

`--no-merge` checks the tree as it is (after resolving conflicts, say); `--no-build` and
`--no-client` skip those parts. The workflow `webui-sync.yml` does the same on `webui/main` each
week, or when started by hand with a ref, and pushes the merge to `webui/sync/<date>`; GitHub
runs it only once the workflow file is on the repository's default branch.
