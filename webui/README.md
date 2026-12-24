# OrcaSlicer web UI

A browser UI for OrcaSlicer backed by `orca-server`, a headless server that links libslic3r. The
[design](../docs/HLSD/web-ui.md), plan, and the rules for keeping upstream merges easy, are in [ROADMAP.md](ROADMAP.md). Changes this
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

### Password and access

On first use, including an upgrade without a password file, **the first visitor sets the
shared server password**. Complete setup on localhost before allowing other devices to
connect. Enter at least eight characters and confirm. Setup signs you in immediately.

Open the **OrcaSlicer logo → Password** menu on desktop or phone to change the password,
sign out, or disable protection. Changing or disabling requires the current password.
Changing it signs out other sessions. Disabling persists across restarts and allows anyone
who can reach the server to use its APIs and set a new password. Choose **Password → Set
password** to turn protection back on.

The server stores a salted PBKDF2-SHA256 hash or the disabled setting in
`<datadir>/web-password`. Keep the data directory private and outside the web root.
To reset a forgotten password, stop the server, move that file aside, restart on
localhost and set a new password. Each browser stays signed in for 30 days
from sign-in, including across server restarts and upgrades that keep the data directory.
Signing out revokes that browser's session. Clearing cookies also prompts for a new sign-in.
The server stores session token hashes and expiration times in `<datadir>/web-sessions`.
To revoke all sessions, stop the server and remove that file before restarting.
Signing out does not erase browser recovery copies.

For remote use, terminate HTTPS at a reverse proxy on a dedicated hostname. Keep the
HTTP listener private. Forward the original Host (including any nonstandard port),
Origin and WebSocket upgrade headers, and set `X-Forwarded-Proto` to `https`. For example,
with Caddy on the server host:

```caddyfile
slicer.example.com {
    reverse_proxy 127.0.0.1:8080
}
```

The client files, health check and session endpoint are public. Other HTTP API requests
and WebSocket connections require a session while protection is enabled. API clients can
POST `{"action":"login","password":"..."}` as `application/json` to `/api/v1/auth` and
reuse the returned cookie. Browser requests must be same-origin. The session cookie is
HttpOnly, SameSite=Strict and marked Secure over HTTPS.

### With Docker

From the repository root, run `docker compose -f webui/docker/compose.yaml up -d --build`.
Open <http://localhost:8080> and set your password. Set `ORCA_PORT` to choose another
local port. To use a prebuilt image, set `ORCA_IMAGE` and replace `--build` with
`--no-build`. Compose keeps projects, settings and credentials in the project's
`data` volume across restarts. Keep this volume when replacing the container.

To build the image from this source tree, from the repository's root:

```bash
docker build -f webui/docker/Dockerfile.build -t orca-web .
docker run --rm -p 127.0.0.1:8080:8080 -v orca-web-data:/data orca-web
```

The first build compiles OrcaSlicer's dependencies, which takes an hour or more; Docker keeps them,
and rebuilds them only when `deps/` changes. The steps are in
[docker/Dockerfile.build](docker/Dockerfile.build).

CI builds an image of `orca-server` with the client and the resources on every push of `webui/`.
On `webui/main` it is pushed to `ghcr.io/<owner>/orcaslicer-webui:main`; every run also keeps it for
a week as the artifact `orca-web-image` (Actions page of the run):

```bash
zstd -dc orca-web-image.tar.zst | docker load
docker run --rm -p 127.0.0.1:8080:8080 -v orca-web-data:/data orca-web:ci
```

Then open <http://localhost:8080>. The image is described in [docker/Dockerfile](docker/Dockerfile).

### From a build

```bash
build/webui/server/Release/orca-server --datadir ~/orca-web-data
```

Then open <http://127.0.0.1:8080>. Options (`orca-server --help`):

| Option | Default |
|---|---|
| `--listen host:port` | `127.0.0.1:8080`. Listen on other addresses only on a network you trust. |
| `--datadir dir` | `OrcaSlicer-web` in the per-user config directory (`~/.config` on Linux, `%APPDATA%` on Windows). It has the desktop's datadir layout, so it can also point at the desktop's datadir, but not while the desktop app is running. |
| `--resources dir` | `resources` beside the binary's directory, else the source tree's. |
| `--allow-same-origin-framing` | Lets pages of the same origin show the web UI in a frame (`frame-ancestors 'self'` and `X-Frame-Options: SAMEORIGIN`, instead of `'none'` and `DENY`), for example behind a reverse proxy that serves several apps. Any page with the same scheme, host and port can frame it, including other add-ons served under other paths. Enable it only if you trust every app on that origin. Off by default. |
| `--bambu-controls` | Enables `--bambu-printers` plus camera, device commands and print submission for saved printers. Off by default. |
| `--bambu-printers` | Allow trusted users to save and remove read-only Bambu LAN monitors and install the optional network plugin. Off by default. |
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

### Add printers from Device

Start the server with `--bambu-printers`. For example, on a machine where only local users need access,

```bash
docker run --rm -p 127.0.0.1:8080:8080 -v orca-web-data:/data orca-web --bambu-printers
```

Restrict access to trusted operators and use HTTPS for remote access.
Anyone who can reach the enabled API can add or remove printers and authorize a vendor plugin
download. Use a private, persistent data volume. Access codes are stored in plaintext under
`lan-printers/<id>/printer.json` with owner-only permissions on Linux. They are never returned by the API.

1. Open **Device** and select **+** (Add printer) beside the printer name. Enter the private IPv4 address and eight-character
   access code from the printer. The optional name distinguishes printers of the same model.
2. **Direct LAN** uses MQTT over TLS with the bundled printer CA. The server identifies the
   printer from its verified certificate when the issuer specifies a supported model.
   **Manual Setup** lets you supply the model and serial. The monitor still verifies the serial.
3. On Linux x86-64, select **Bambu Network Plug-in** to use Bambu's LAN client instead.
   The plugin is absent from the source and images. Only **Install and connect** after consent
   requests a download from Bambu Lab. The server installs the networking library under
   `plugins/` in its data directory and runs a separate worker per plugin printer. It does
   not install camera libraries. An installed plugin can be reused by additional printers.
   Choose **Update plug-in** under the same connection method and confirm to fetch
   the latest compatible release. The worker picks it up on restart. The server
   keeps the installed file if downloading or unpacking fails. A release outside the
   supported 02.08.04 series is rejected before the archive is downloaded.
4. Open the printer picker to switch printers. **Remove printer** in that menu stops that connection and
   deletes its saved configuration. Remove and add the printer again to change its access code.
   Saved printers resume when the server restarts with the flag enabled.

**Status** shows the selected printer’s reports. **Storage** opens the server’s separately
configured storage destination. **Update** shows the reported firmware version.
**Assistant(HMS)** lists current printer alerts. The network plug-in entry shows the
detected series and expands to list files on the server.

### Control saved printers

Use `--bambu-controls` in place of `--bambu-printers` only on a trusted network.
**Anyone who can reach the server can view cameras, move or heat a printer and start or stop jobs.**
Leave the server in monitoring mode when you only need status and AMS checks.

Open **Device** and select a printer. Printing progress, the active file and pause, resume or stop controls sit below the camera. The highlighted AMS slot shows which material is feeding the printer.
Temperature, fan, light, movement and AMS controls are on the right. Expand **Fan** to adjust
individual fans. Available controls depend on the printer profile, reports and current job.
Confirm the homing reminder once for all three axes. It resets when you switch printers,
leave the Device page, or the printer stops being ready for manual movement.
Command errors appear below the controls. Successful requests leave the layout unchanged.
Select the camera preview or **Open camera** to start viewing. **Close camera** stops polling.
Camera viewing uses a direct LAN connection even for plugin printers. Linux server images include
`python3-av` and `python3-pil` for the on-demand camera worker. It verifies the printer certificate,
returns JPEG frames and disconnects after eight seconds without requests on most printers.
On the P2S, closing the camera stops browser updates immediately. The server keeps
the stream open for 60 seconds after the last request so you can reopen it quickly.
It keeps the latest frame in memory and saves only the intermediate certificate
beside the printer configuration. Each new worker verifies that certificate against
the bundled roots and refreshes it from the printer’s MQTT endpoint when needed.
The Bambu camera player allows up to a minute for the first frame or a reconnect.

Select a spool in **Device** to edit the material, read its RFID tag or load it.
The active tray, AMS temperature, humidity and speed mode follow printer reports.
**AMS settings** offers automatic refill and RFID preferences when available.
The three RFID preferences are written together, so editing requires all three values
and an idle printer. **Print options** shows the inspection switches and sensitivity
levels supported by the model and reported by its firmware. Changes follow live reports.
**Flow dynamics calibration history** requests records for the current nozzle.
Under **Update**, **Refresh firmware version** requests the installed version.
It does not install firmware.

To print, slice one plate and open **Print plate**. In **Send print job**, review the
sliced preview, time, weight, printer and bed type. The refresh button updates the
printer list. Select a filament tile to change its AMS slot. A1 is the first slot in the
first AMS. If the slice already uses the right material, select the tray here without
syncing or slicing again. A detected tray remains selectable at an estimated 0%.
Check that the spool has enough filament before starting. The upper swatch shows the sliced color and the lower swatch shows the spool.
Check the bed is clear, then choose **Check mapping** and **Start print**. The printer must be idle and report
a matching nozzle for a single-nozzle slice. Bambu printers can continue to report `FAILED`
after a job ends. An online printer in this state can start a new job when it explicitly
reports zero print errors. Orca uploads the 3MF over FTPS and rechecks the
printer before requesting a start. Three seconds after a successful send, the dialog closes and **Device** opens for the target printer.
Check the printer's actual job status there. Failed or cancelled transfers stay in the dialog.
For a single material, choose **Use external spool** and verify the loaded material yourself.
The dialog shows the bed type from the slice. Check it against the installed plate.
Review bed leveling, flow calibration, vibration calibration and timelapse before starting.
Printer firmware determines which options it honors.

Use **Upload only** to keep a plate on the printer. For several sliced plates, open
**Print all**, choose a managed printer, select the plates and click **Upload selected plates**.
Each transfer checks the reviewed slice. A failure stops the batch and leaves completed files
on the printer. Keep this dialog open until the batch finishes. Clear the bed and start each
plate separately. A configured print queue has its own start policy.

Under **Device** → **Storage**, managed Bambu printers support downloading files up to
256 MB, playing compatible MP4 timelapses and deleting listed files after confirmation while
idle. **Reprint** opens a fresh review for one of the last 32 uploads per connection
when its original slice is still in memory.

### Manage Bambu LAN prints

**Add printer** looks for nearby Bambu printers using SSDP. If multicast cannot reach the
server (common on bridged container networks), enter the IP manually. Confirm the printer
identity and supply its LAN access code.

Use **Add to queue** in the print dialog or **Queue from storage** for a trusted, compatible
single-plate sliced 3MF on the printer (one nozzle, up to 256 MB). Under **Device → Print jobs**,
drag jobs or use the arrows to reorder them. **Review** or **Reprint** lets you check the current
AMS mapping before starting each job manually. Clear the bed first. A storage job can start
in place when the filename is safe and the bytes still match. Otherwise the server uploads
its saved copy. Reviewing metadata cannot establish that G-code is safe.

The server keeps sliced files and job records under `print-library` in its data directory.
Protect that directory and remove unneeded jobs to reclaim space. History starts with new
server print requests. Outcomes depend on observing the matching job on the printer.
Completed-job totals use slicer estimates for filament and cost, in the filament profile's
currency. Missing prices do not contribute to the cost total.

For a matching active multi-object print, open **Device → Status → Skip objects** and
select parts on the plate or in the list. Leave at least one part printing. Skipping cannot
be undone. Confirm the change on the printer.

Speed controls appear during printing. On Bambu and Klipper printers the manual extrusion
buttons request 10 mm of filament movement while idle with the nozzle at 180 °C or above.
Use those buttons only with a suitable temperature for the loaded filament.

### Assign materials and colours

In Prepare or Preview, open any filament dropdown and choose **Add/Remove filament**.
Search the built-in presets compatible with the active printer and process, or filter by
vendor and material. Check the presets you want in the picker and click **Apply**.
This saves the list on the server for everyone using it. Existing slot assignments stay
unchanged. To hide a preset marked **In use**, first select a replacement for each slot using it.

In Prepare or Preview, open a filament dropdown. Loaded AMS and CANVAS trays appear
above the presets. Pick a coloured slot to apply its colour and a matching material preset
to that project filament. Trays without a compatible preset are disabled. The print dialog
still controls which tray feeds the printer.

Click the numbered colour swatch to edit colours manually or use **Sync all** to copy
loaded trays in order. Extra filament slots are retained so existing assignments keep their numbers.
Choose compatible presets for unmatched materials, check the swatches and click **Apply**.
Assign objects from their context menu or paint individual faces, then slice again.

Use **−** in the Filament header to remove the last filament. If an object, part or painted
area uses it, choose a replacement for all plates and click **Remove**. **Undo** restores
the filament and its assignments together. Every project keeps at least one filament.

Prepare and Preview show slicing failures above the plate, even with the sidebar closed.
Each error identifies its plate. Select another plate’s number to inspect it. Retrying a
plate clears its previous error when the new job starts. Background job failures also
appear as dismissible alerts, with job history under **Notifications**.

If a saved prime tower extends outside the printable area or overlaps an object or an
excluded area, the slicer looks for a clear spot on that plate. The adjustment applies only to the
slice. The project keeps its original coordinates. If no spot fits, slicing still reports the placement error.

With multiple filaments, choose **Flushing volumes** in the Filament header in Prepare or Preview. Each row is the old
filament and each column is the new one. Select the nozzle, edit a transition in mm³
or choose **Recalculate**, then check the scaled results and choose **Apply**.
Automatic calculation updates transitions when the printer, filament or colour
changes. The Centauri Carbon 2 uses ElegooSlicer's ×1.0 multiplier and colour overrides.
Its sliced G-code also leaves the print speed alone at filament changes, so a speed chosen on the
printer or in **Device** lasts. Syncing from CANVAS picks the preset you applied the last
time you synced that tray, while the tray holds the same material. This is remembered in the browser.

In **Device**, select a reported slot and expand **Edit tray filament** to update the printer.
A printer reporting remote drying support and dryer settings also shows drying controls.
If the printer has no drying settings, configure them on its screen first.
Start uses the settings displayed for that unit and requires an idle printer. Verify every
spool in the unit can use that temperature and duration.

### Connect an Elegoo Centauri Carbon 2

Enable LAN mode, web access and an access code on the printer. In **Device**, open **+**,
select **Elegoo Centauri Carbon 2 (LAN)** as the connection method and enter its local IPv4 address
and LAN access code. No Elegoo account or Bambu plugin is required. The server connects over
plaintext HTTP and MQTT, so use a trusted network. The device registry and server flags are
shared with Bambu printers.

Installing the first CC2 nozzle variant enables the model's bundled material list. For an
existing installation, enable the desired ECC2 materials in the filament catalog. Check the
selected preset in Prepare before slicing. In **Print plate**, choose the matching printer,
verify the nozzle, choose the actual textured or smooth plate and review leveling and timelapse.
The first number of each Canvas assignment is the unit, the second is its tray. Each tool
needs a separate tray with the sliced material type. Check any color differences. For a
single material without reported trays, explicitly confirm the external spool.

**Upload only** transfers G-code to the printer. **Start print** uploads the reviewed slice and requests fresh machine and Canvas reports before sending the
start command. If the inventory no longer matches, the uploaded file can remain on the
printer. Check the physical printer for actual tray selection and print status.

**Device** shows temperatures, fan speeds, active and loaded Canvas trays, and print
progress. Open the MJPEG camera on demand. Controls include pause, resume, stop, speed,
heating, fans, light, homing, jogging, leveling, vibration calibration and automatic refill.
Select a Canvas tray to load, unload or update its material. **Storage** lists internal
and USB files, supports confirmed G-code deletion while idle and shows print history.
These controls use the CC2 LAN protocol. Firmware support and the physical behavior of
tray mapping still need verification on a printer.

### Elegoo Cloud preview

With printer management enabled (`--bambu-printers` or `--bambu-controls`), open
**Device → + (Add printer) → Connection method → Elegoo Cloud** in any browser. Orca uses one Elegoo account for the entire
installation. Every browser with access to Orca can read the printer list, browse
filenames or disconnect that account. Only expose the server on a trusted network.

For initial sign-in or an expired session, use the helper on your computer. Elegoo's
[slicer sign-in flow](https://github.com/0xpraet0rian/orca-elegoo-cc2-cloud/blob/main/docs/PROTOCOL.md)
requires a desktop browser interface. From this checkout with Node 22.12 or later,
run these commands using your own trusted HTTPS server URL or HTTP on localhost.

```sh
cd webui/client
npm ci
npx playwright install chromium
npm run elegoo -- https://your-orca-server.example/
```

In the window that opens, sign in to OrcaSlicer if prompted, then select **+ (Add printer) → Elegoo Cloud → Sign in with Elegoo**. Enter your
credentials only in the separate Elegoo window. Closing that window cancels sign-in.
The helper sends the resulting session directly to your chosen Orca server. Once your
printer list loads you can close the helper. In an ordinary browser, open **Device →
+ (Add printer) → Elegoo Cloud**, choose a printer paired through Matrix and select **Browse files**.

Orca validates the session against Matrix and saves access and refresh tokens in
`elegoo/session.json` under the server data directory. This file is unencrypted.
Orca restricts it to the owner on POSIX. Protect the data directory and backups.
Orca attempts to refresh an expired token on demand when a refresh token is available.
**Disconnect** removes the saved session across browsers without revoking other
Elegoo clients. Previously loaded printer and file names can remain in job history.

For a Matrix-paired Centauri Carbon 2, enable `--bambu-controls` and choose **Connect cloud printer**.
Anyone with access to this server can then use the account to control printers and send files.
One tab holds the live connection for one printer. Keep it open during transfers.
Use **Close cloud connection** to switch tabs or printers without signing out. After a
lost connection, allow up to 90 seconds for the previous tab's reservation to expire.
LAN printers remain available independently.

The browser loads integrity-checked Agora libraries from jsDelivr on demand for
messaging and, when you open the camera, video. It receives short-lived connection
credentials. The account session stays on the server. Device polls the printer for
status and CANVAS trays and provides controls, storage and history. For a single
sliced CC2 plate under 500 MiB, review the tray mapping and approve sending G-code
through Elegoo storage. The server uploads the file and passes the signed download
URL to the connected tab. **Start print** asks for separate confirmation after
the printer downloads the file. Declining leaves the downloaded file on the printer.

The cloud and LAN simulators exercise these protocols without a physical printer.
Real sign-in, firmware compatibility, video, printing and concurrent Matrix app
notifications including spaghetti alerts still require hardware verification.

### Connect Klipper through Moonraker

To reuse a desktop profile, place its physical printer JSON in
`<datadir>/physical_printer/` with host type `moonraker` and a private IPv4
URL including the port. For HTTPS with a private CA, place the PEM alongside
the JSON and set `printhost_cafile` to just the filename. The certificate must
cover the IP address. Keep these files private. Under **Physical printer presets**,
choose the connection to test and save. Only the server reads the API key.
In the printer picker choose **Edit** beside a Moonraker printer, then select the updated
profile or re-enter the HTTP settings and key. The server tests the replacement before
saving it. To change the address, port or protocol, add a separate connection.

In **Device**, choose **+** and **Klipper / Moonraker**. Select a discovered printer or use
**Find printers** to repeat the Bonjour search. The server must receive mDNS multicast
from the LAN. If a Docker bridge or network boundary blocks it, enter the private IPv4 address and
HTTP port (usually 7125). Supply an API key if Moonraker requires it. Use a trusted network
because HTTP transmits credentials without encryption. The server checks the connection
before saving. Saved printers reconnect automatically. No Bambu plugin is involved.

Select a compatible Klipper profile in Prepare. Check the machine geometry, nozzle and material
before choosing the printer in **Print plate**. Moonraker does not match your slicer profile
automatically. **Upload only** stores G-code in the gcodes directory. **Start print** requires
confirmation and an idle printer. Device polls the printer and offers temperature, part fan,
homing, jog, extrusion, speed, pause, resume and stop controls. Actual limits and available
commands depend on the Klipper configuration. Testing used a simulated Moonraker service.

In Prepare and Preview, project tabs start at the viewport edge. Collapse the sidebar to give the tabs and plate the full width. On compact screens, open **Settings** to reach the project tabs.

### Dialog windows

Drag the title bar to move a large dialog. Double-click it to maximize or restore the
window. The down arrow collapses the dialog to its title bar while keeping edits in place.
Restore or close it to continue working. The workspace stays dimmed and inactive while
a dialog is open. Small confirmation prompts retain their compact layout.

### Exchange printer and filament profiles

Open the Orca logo menu and choose **File → Import Configs** or open **User presets** in
the sidebar. Select one or more JSON, ZIP, OrcaSlicer (`.orca_printer`, `.orca_filament`, `.orca_bundle`)
or Bambu Studio (`.bbscfg`, `.bbsflmt`) files. Existing presets are kept. Files are processed in order. If a file
fails, earlier imports remain saved. Install parent profiles first.

Save edited presets before choosing **File → Export Preset Bundle**. Search and select
one or more printers with optional filament and process presets, or choose a filament bundle and
check the printer vendor. Use JSON for one preset or ZIP for a mixed selection.
Install matching parent profiles on the destination first. Import skips duplicate names.
**Export presets** on the Import tab downloads all saved user presets. System presets and
printer connection credentials are excluded.

Open **Printer settings → Extruder** to adjust **Retraction** and **Z-Hop**.
Expert mode shows all ten retraction and six lift settings. Select the extruder first.
Variant-specific settings follow its active nozzle. Wipe percentages share a 100% total.
Enable wiping to adjust its distance, and raise Z-hop above zero to edit lift limits.

In printer settings, open **Custom build plate** to choose an SVG or PNG texture
(PNG up to 4096 pixels per side) or an STL model. Each file can be up to 12 MiB.
Use **Reset** to clear an override. Save the printer preset to keep the change.
Use a printer bundle or ZIP to carry custom files to another machine. JSON alone
cannot include them. Bundles use desktop Orca’s per-printer `printer_asset` manifest
and have a 32 MiB unpacked size limit. The server stores assets by content hash
under `bed-assets` in its data directory.

### Plate surfaces and preset editors

In Prepare or compact Settings, **Plate type** selects the project surface on
printers with selectable beds. New projects remember the printer preference.
Use Plate Settings to override an individual plate or restore inheritance.
An unsupported override appears crossed out beside its replacement. Slice again
after changing surfaces.

On a Centauri Carbon 2 the send window's **Build plate** follows the sliced
surface: textured for A, smooth for B. For any other surface it stays empty and
**Start print** waits until you choose one. Your choices there (build plate, bed
leveling, timelapse) stay when the printer's Canvas updates.

Pattern menus in **Strength**, **Quality** and **Support** show the desktop icon
beside each choice that has one. The selected icon stays visible when the menu
closes. Type to find a pattern or use the arrow keys to move through the list.
Press Enter to select or Escape to cancel.

Use **Set...** to edit compatible printer or process lists, small-area flow
compensation and filament ramming. **Compare presets** can show two saved presets.
Choose current edits on the right to transfer checked values from the left.
Save the edited preset separately to keep the result.

**File → Migrate Filament Presets** previews printer compatibility lost when
system profiles changed. Review the preset names, parents and printers, then
confirm to back up the user folder and apply the changes. The ZIP remains in
the server data directory. Explicit compatibility lists are left alone.

### Inspect G-code

**File → Open G-code** opens a separate viewer. Choose plain G-code or select
a plate from a sliced 3MF containing `Metadata/plate_N.gcode`. The file and the
total uncompressed G-code must each fit in 64 MiB. The browser sends the selected
G-code to the server for temporary analysis. It uses the current printer bed as
a visual reference. The viewer shows layer and move sliders and estimated time.
It cannot start a print or replace a project's slice.

### Import from link

Paste a Thingiverse, Printables or MakerWorld model page outside an editing field, or
choose **Import from link** under **File** or on the **Project** page. Check the models
you want and choose **Import**. The slicer downloads the selection first, then opens it
in one new project in Prepare. For MakerWorld, the list contains 3MF print profiles.
The linked profile is preselected when available. Opening a 3MF in an empty project
keeps the filament colors and slot order, including unused slots. Matching installed
filament presets are used when compatible. Otherwise the project keeps local filament
presets. Check the materials and printer before slicing. Adding files to a populated
project leaves its palette unchanged.

When available, the browser shows the site's public file thumbnail or the first plate
of each MakerWorld profile automatically. Click it to enlarge it. These images do not
require downloading the model. The actual import may still require sign-in.
If no image loads, choose **Preview** to try downloading and rendering the file.
Local files and ZIP entries preview automatically as you scroll. The slicer server reads
the file without opening a project. A preview over 1.5 million triangles can be unavailable even if the file
can be imported. The dialog reuses up to 256 MiB of provider downloads.

MakerWorld requires a Bambu Cloud session for 3MF downloads. If you choose **Import**
without a session, the dialog opens **Sign in** and resumes the selected import after
verification. You can also expand **Sign in** before importing over HTTPS or localhost.
MakerWorld accepts Bambu Cloud
email and password with email or authenticator verification, or an access token.
Thingiverse and Printables accept provider access tokens. Use only a trusted slicer server.
It forwards credentials to the selected provider and keeps tokens in memory for up to
12 hours. Reloading the page loses the connection in that tab. **Disconnect** removes
the session from the server. Pasted tokens are checked on use.

If the site requires browser verification, use **Source** to download the files yourself,
then **Choose files** to select models or a ZIP in the same dialog. The selection is
limited to 100 models, 64 MiB per model and 256 MiB total.

On phones the page requests a fixed scale and uses larger form text to avoid zoom on
focus. Pinch inside the 3D view to zoom the camera. Browser accessibility settings can
override page zoom limits.

### Slicing several plates

Choose **Slice all** from the Slice menu, then press **Slice all** on the toolbar.
On a phone, tap **Slice all** once in the action sheet. Each plate with printable
objects gets its own slice. The toolbar follows the active job and a checkmark
appears on each finished thumbnail. Choose **Review** on a failed plate to inspect
the error. Select a thumbnail to see that plate’s toolpaths and **Summary**.
You can switch the **View** dropdown to **Filament**, **Line Type** or another view.

### Geometry exports

Choose **File → Export STL / DRC / 3MF** to download combined geometry, a ZIP
with one STL or DRC per object, or a generic 3MF with separate objects. The files
include transformed model parts. They omit modifiers, negative volumes, painting,
plate settings and preset data. For editable projects, use **Save Project**.

For a current, fully loaded slice, **Preview → Export toolpaths as OBJ** saves
visible extrusion geometry up to the move slider. Hidden roles and travel moves
are excluded. Large ranges can take time and memory to convert in the browser.

### Desktop menus and shortcuts

The Home icon opens your projects. Open **Preferences** from the sliders in the
top bar or the **OrcaSlicer** menu. Choose **Orca** (default teal), **Bamboo**
(green) or **Elegoo** (blue) independently of dark mode. On phones, use the
OrcaSlicer menu for theme, dark mode and language.

The filament picker shows two columns on desktop. Select the numbered square
to change colour, the preset name to switch material, or **•••** to edit the preset.

**Preferences** controls language, appearance and display units for
object positions and sizes in this browser. Project coordinates remain in millimetres.
Reset clears remembered primitive sizes and CANVAS tray preset choices. Unsaved
changes still require confirmation. Under **Keyboard shortcuts**, search by action
or key, focus an editable binding and press the replacement shortcut. Keep the
same modifier. Transform, editing tool, instance and camera bindings are editable.
Desktop-only commands remain visible as references. Reset inside this section
restores the generated bindings.

The language menu includes English and 22 translated catalogs. Web-specific
translations are machine-generated and awaiting review. Check the original
English shown alongside sensitive confirmations before acting.

The Orca logo opens File, Edit, View, Language and Help. In Prepare use Ctrl/Cmd+I to import models
and Ctrl/Cmd+A to select all. A arranges, Q orients, V toggles printable and D toggles auto drop.
Select a part and press C to cut, L to paint supports, P for seams, H for fuzzy skin, N for
color, T for embossing, E for brim ears, U to measure or B for mesh operations. Escape closes
the active tool. Text fields keep their editing shortcuts.

Use Ctrl/Cmd+C, X and V to copy, cut and paste objects across project tabs in the same
browser tab. **File → Import ZIP Archive** accepts up to 100 meshes and 256 MB of model
data. **Help → Troubleshoot Center** shows diagnostics.

Use Y for Assembly to align two parts of one object by their bounding boxes.
Texture displacement adds up to eight height maps across a part. Select **Add layer**,
load an image and set its depth, size, rotation and inversion. Switch layers to edit,
hide or remove them before applying. **Apply** bakes the visible layers into
its mesh. Undo restores the previous geometry.

### Edit plates in Preview

Right-click the active build plate in Prepare or Preview. **Add Primitive** creates a standalone
object even when the plate is empty. **Add Handy models** loads examples from the desktop
collection. Model edits return to Prepare and invalidate the affected slice.
For **Reload All**, select files matching the part names. In browsers that support file
handles, use **Reload linked files** to reread those files after editing them elsewhere.
Confirm the replacements before applying them. If the view reloads or access expires,
select the files again with **Reload All**. For **Replace all with 3D files**,
choose one file per model part and check the proposed order before confirming. Each successful
file replacement is a separate undo step.

Prepare and Preview use the selected Elegoo printer's plate model and texture.
On 256 mm Centauri plates, **A** marks the textured side and **B** the smooth side.
Custom bed assets take precedence. On supported 256 mm Bambu beds, both views display the selected bed type's
desktop markings. Use plate settings to change the surface. **Export all sliced file**
downloads a ZIP with a sliced 3MF for each plate. **Send** and **Send all** open
upload-only review without starting a print.

### Monitor a LAN printer

Use `--bambu-monitor /private/printer.json` with the same private file format as
[printer storage](#send-to-printer-storage). The monitor is independent of upload
permission. Specify both flags to enable both features. Choose one status source,
either LAN monitoring or replay. Limit access to trusted users.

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
a test certificate and synthetic reports. A physical P2S in LAN mode reported temperatures, print progress and a nozzle diameter over direct MQTT. The vendor plugin path still needs physical verification.

### Monitor a simulation

Open **Device** while replaying the P2S example. The monitor shows progress, remaining
time, layer, temperatures and loaded AMS trays. **Pause**, **Resume**, **Stop** and
**Restart simulation** affect the shared server replay only. A stale revision is rejected.
Restart replaces the entire state. Opt in to browser notifications on the Device page
in a secure context to receive finish or failure alerts while the page is open.

For a connected Bambu printer, enable **Notify me when printing finishes or fails, even
with this tab closed** on Device. This requires HTTPS or localhost, browser permission
and a supported Google, Mozilla or Apple push endpoint. The server stores the subscription
and sends an empty push on a monitored transition to finished or failed. The browser
retrieves the outcome with its login session. If the session has expired, the alert asks
you to check the printer. Turn the option off on each device to stop these alerts.

Device status shows Wi-Fi signal in dBm, stage number and speed percentage when
the printer reports them. Repeated status frames preserve the current revision.

The LAN monitor suite replays synthetic A1 mini, X1 Carbon, P1P, P2S and H2C
reports over MQTT with TLS. It checks that repeated reports preserve revisions.
The synthetic `webui/tests/server/fixtures/bambu/p1p.json` exercises a failure and
an HMS message. A fixture may specify a three-character `hms_catalog` for descriptions
from the bundled English catalog. Unknown messages retain their hexadecimal codes.
These examples are synthetic and do not establish device or firmware compatibility.
The network plugin inventory lists local files. Installation is offered during printer setup.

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
Anyone with API access can upload to the configured printer.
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
may leave a .part file on the printer. The standalone storage destination accepts one plate at a time.

In **Device**, choose **Print files** to list .3mf and .gcode files in the storage
root, or **Timelapses** for .mp4 and .avi names inside the timelapse folder. The
printer must support FTPS directory listings (NLST). No listing is requested until
you select a folder. **Refresh** reads it again and the filter searches the loaded
names locally. Filenames are visible in job results to other connected clients.
This standalone storage browser lists names only. Managed printer actions require a saved printer with controls enabled.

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

For Bambu Lab plates with object labels, the server also renders a 512 × 512 top
view and a matching selection map for Skip Object. Each visible instance encodes
its G-code label ID in the map's RGB channels, least significant byte first.
Previously transferred files need a new export and upload to include these images.

The first export starts an `export_3mf` job. Further exports of the same slice reuse the file.
Changing the model, plate codes or preset invalidates the corresponding download. Export
does not send a command to a printer.

To exercise the API after building `orca-server`, install Pillow for the image checks and run
`python3 webui/tests/project/test_sliced_archive.py` from the repository root. Set
`ORCA_SERVER_BIN` for a non-default build location. The test starts an isolated loopback
server, selects the bundled P2S profile and checks two plates. No printer or plugin is needed.

### Print queue

To enable **Print plate** and **Print all**, pass `--print-queue /path/to/queue` and configure a
compatible local print service to watch that directory. Keep it outside the web root and restrict
server access to trusted operators. Anyone with server access can submit G-code.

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
On **Home**, use **Install app**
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
angle on narrow portrait screens. Prepare and Preview share the camera. Both draw the printable surface and grid above the vendor bed model.

On devices with a touchscreen as the primary pointer, Preview draws the 3D canvas
at up to 1.5 device pixels per CSS pixel and disables multisample antialiasing.
This reduces graphics memory use on high-density screens. Fine edges may look
less smooth. Layer data, G-code and the resolution of the controls stay unchanged.

On phones, tablets and browsers that report under 4 GB of memory, sliced previews larger than
12 MiB start in **Overview (sampled)**. Other devices open the full preview, in a narrow panel as
well as a wide window: up to 512 MiB when the browser reports 8 GB of memory, otherwise up to 256 MiB.
Drag **Layer** to jump to a layer anywhere in the print.
The viewer waits briefly for your finger to stop, then requests the section containing
that layer. Use **Preview detail** to load a specific range or return to the overview.
The numbers on the slider refer to the whole print. A very dense layer can
span several ranges. The overview skips segments, so use a range to inspect
walls and gaps. **Full detail** loads the entire preview for layer-code editing,
the legend and OBJ export. It is available for previews up to 192 MiB on those devices and up to
256 or 512 MiB on others. The download is packed on the server (about 7 times smaller) and fetched in spans of up to 16 chunks per
request, so it crosses the network at about a seventh of its size, even behind a proxy that undoes HTTP
compression and is slow per request. It needs about four times the
unpacked size in browser memory. If the viewer runs out of
memory or loses its graphics context in detail mode it retries in Overview.
If the tab dies, or the viewer runs out of memory, while loading a preview over 192 MiB, the next visit to
that slice in the same browser session starts in the overview.
Printing and G-code downloads always use the complete slice.

The server keeps up to 2 GiB of recent slice results under `projects/slices`
in the data directory. After a restart it restores the preview, G-code and
sliced 3MF when the saved workspace, resolved settings and file checksums match.
Changes to the workspace can invalidate all its cached plates. If a result was
evicted, damaged or could not be cached, slice again.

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
Tap the printer name to switch printers. Saved printers support camera and controls with `--bambu-controls`.
The standalone LAN monitor is read-only. Browser notifications require a supported secure context and consent.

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

In **Prepare** and **Preview**, use **＋** on the project bar for a new tab. Select a tab to
switch projects. Each keeps its own model, active plate, printer, process edits, filament
slots and colours. New projects inherit the current selections. Use **Rename project** or
double-click the tab title. **×** saves and closes a tab in this browser window. Reopen
it from **Home** or **Project**, where the latest server saves appear first. **Delete**
removes the server project for everyone after confirmation.

The server checks for changes every two seconds and saves them under `projects/` in its
data directory. **Save to server** writes immediately. Keep that directory on a persistent
volume. **Saved** on the tab bar means the server has a copy. After a restart the server
reopens saved projects, including unsaved edits to presets. Undo stacks and active jobs are session-only. Recent matching slices can reopen from disk. Open tabs and the active project are local to the browser
window. Clients opening the same project share edits, and the installed preset library is shared.

Use **Recovery copies** to restore an editable browser copy into a new project with its saved settings. Restoring does not resume a print or restore undo history.

After a nonempty project loads or changes, the client waits about two seconds for edits
to settle and requests a 3MF. **Autosaved** means the browser finished storing it in
IndexedDB. Tap the status to see recent copies. Use **Download 3MF** to save an older revision
without changing the open project. The browser keeps up to three successful revisions
per project in each page session and ten copies overall for this origin, newest first.
Use **×** and **Delete copy** to remove one. A failed save keeps the
previous copy and offers **Retry**. Closing before autosave completes can lose recent edits.
Site data can be cleared or evicted, and other users of this browser profile can see the copies.
Use **Save Project** for durable files.

Use **Open Project** (Ctrl+O) to open an editable 3MF in a new project. **Add** imports
models into the current project. **Save Project** (Ctrl+S) downloads a 3MF you can edit
before slicing. On macOS use Command. The download includes the current print settings,
plate layout, names, locks, part transforms, plate overrides and layer markers. Open trusted projects only. Machine G-code in a project can control your printer.
When you confirm, Open uses the installed presets named by the file and applies saved
printer, process, filament and flushing values to this project. If a preset is unavailable,
you can cancel or use current presets. Check the bed, materials and calibration before
printing. Add keeps the destination settings. Web-generated calibration ramps travel
with the editable project when you use its settings. Preset changes participate in
Undo, Redo and autosave. Re-slice after edits before downloading G-code.

In Preferences, enable **Slice the active plate after 5 seconds without edits in Prepare**
to refresh an unsliced or stale plate automatically. This option starts off. It only
slices while Prepare is open and never sends the result to a printer.

For dense parts, Prepare can show a rough mesh first and refine it as data arrives.
Compact devices can use a smaller display mesh. Editing, slicing and project export
use the original geometry.

Use the cube or **View** list at the bottom right for axis views. Switch between perspective
and orthographic projection there. The canvas uses bundled vendor bed assets where available.
The grid and printable surface stay above the bed model as you orbit the camera.
Hover over a model to highlight it. Drag on the bed to move it, or use M for axis handles,
R for rotation, S for scaling and F to lay a face on the bed. The status bar's **Notifications**
panel shows recent jobs, warnings and errors.

To compare ten generated projects with the desktop CLI, use a dedicated scratch directory.
The command replaces generated archives in that directory.

```bash
ORCA_SERVER_BIN=/path/to/orca-server python3 webui/tests/project/desktop_parity.py \
  --work /tmp/orca-parity --desktop /path/to/orca-slicer
```

For separate containers run `--generate-only` on the server side and `--compare-only`
with `--desktop` on the desktop side using the same work directory. Add `--reuse-desktop`
to `--compare-only` to recheck existing pairs without a CLI. The command exits nonzero
for any difference or failed case. Use `--slice-only` to check engine versions, executable
commands, time, filament, object counts and archive integrity while still reporting differences
in packaging and preset keys. Use `--printer-package` to also fail on unexpected archive
entries and setting changes outside the known differences for these ten fixtures. In `report.json`, paired values list Web first and
desktop second. Compare matching versions when investigating differences. Headless CLI
builds may omit thumbnails. The Web archive must independently include valid image
headers, object labels, metadata paths and a matching G-code checksum.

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

- Use **Copy part** in the object list, select one destination object on an unlocked plate
  and choose **Paste part**. The copy keeps its volume type and relative placement.
- **Measure** shows the part dimensions. Click two points for distance and XYZ differences,
  or a third for the angle at the second point. Enable vertex snapping for exact corners.
  Pick three rim vertices to fit a circle. Use its center as the first point and pick a face
  to read perpendicular distance to that plane.
- **Cut** takes one instance with plain model parts. A planar cut passes through all parts. For multipart cuts, place pins within the selected part. The centered dovetail spans the assembly. Tap − or + to adjust the plane by 0.1 mm. Choose X, Y or Z, optional tilt and azimuth, and the distance from the
  minimum of the projected bounding box, or drag the model to move the plane. Choose **Add connectors**
  and click to project connector centers onto the plane. Each click
  uses the current radius, insertion depth and dowel setting. A fixed pin stays on the lower
  piece. A tilted cut places the upper cut face down. Fixed pins stay upright. A loose dowel prints separately and has a socket in each piece. Socket clearance
  defaults to 0.15 mm radially and 0.2 mm in depth. Set the clearance and choose round or
  square connectors for the cut. For a centered dovetail, set width, depth, flank angle
  and both tolerances. The preview shows the plane. Check the joint after applying.
  Keep either or both halves and choose automatic, original or cut-face orientation.
  Fixed pins stay upright when placing cut faces down. Check placement before slicing.
- The **Support painting**, **Seam painting**, **Fuzzy skin painting** and **Color painting**
  tools preview their assignments on the part. The brush splits
  triangles by default. Turn off splitting to paint whole triangles, or use Fill for a
  connected flat surface. Smart fill follows adjacent faces up to the selected angle.
  Bucket fill follows connected triangles of the same state. Gap fill limits that selection
  by area. **Fill enclosed gaps** fills small unpainted islands. Color painting grows
  adjacent materials inward. Other channels require a single surrounding state.
  Split triangles act as boundaries. Green enforces and red blocks. Apply before changing channels.
  Reopen the tool to inspect the saved facets. Slice the plate to check the resulting paths.
- **Text / SVG emboss** adds raised text or SVG artwork on the plane of a clicked face. Engrave adds
  a negative volume. Choose a bundled style or a TrueType or OpenType font installed on the server.
  Rotate either type of artwork. Text accepts 256 UTF-8 bytes and SVG accepts 256 KiB.
  Select the base part and use **Edit text** to update a label at the same or a new location.
  Enable **Follow curved surface** to project the artwork along the clicked face normal.
- **Assembly** can align bounding boxes or mate picked faces. Choose a fixed part and enable
  **Mate picked faces**. Click the contact point on the moving part, choose **Pick fixed face**
  and click its counterpart. Apply rotates the moving face to oppose the fixed one and adds
  the chosen gap. This resets variable layer heights.
- **Texture displacement** previews the actual displaced mesh after you pause editing.
  Disable **Live preview** on slow connections. Apply bakes the whole-part texture.
- **Mesh operations** can simplify to a target triangle count or repair a part. Union, Difference and
  Intersection use another volume in the same object and consume that volume on success.
- **Brim ears** projects clicks to the bed. Set the radius before placing each ear.
- **Variable layer height** uses the slicer's layer limits. Manual rows interpolate in ascending
  Z order. Adaptive replaces the curve using the shape and quality setting. Smooth operates
  on the last applied profile with a radius and optional minimum preservation. Clear the
  manual rows and apply to return to the preset.

**Calibration** in the plate toolbar creates a separate plate on a flat-bed printer. Flow
rate has two passes. Pressure advance, temperature, retraction, maximum volumetric
speed and vertical fine artifact (VFA) towers use filament 1. Set the volumetric
ramp in mm³/s or the VFA ramp in mm/s. VFA can scale the model to the nozzle
and use half its diameter as the layer height. Leave scaling off to use the
reference geometry and preset layer height.

Klipper, Marlin 2 and RepRapFirmware profiles also offer **Cornering** and
**Input shaping** frequency and damping sweeps. Cornering uses the SCV V2
model with jerk in mm/s or Marlin junction deviation in mm. Input shaping uses
the fast tower and the firmware's default shaper. RepRapFirmware uses one
frequency for both axes. Inspect the commands and confirm the actual firmware
supports them before printing. The calibration guide opens in a separate tab.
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

### NAS deployment

Use [TrueNAS Install via YAML](https://apps.truenas.com/managing-apps/installing-custom-apps/)
with [truenas.yaml](docker/truenas.yaml), replacing the dataset path with an existing
private dataset. On Unraid, copy [unraid.xml](docker/unraid.xml) to the Docker
`templates-user` directory and select it under **Add Container**. Check the mapped
directory and substitute an available image tag from your build if needed.
Both templates bind to loopback. Forward port 18080 over SSH to complete setup,
then configure a private HTTPS reverse proxy. Keep the data directory across upgrades.

### Embedded printer interfaces

For a trusted Mainsail, Fluidd or OctoPrint installation, run a separate HAProxy
listener using [printer-ui.cfg](docker/printer-ui.cfg). Replace the backend address,
printer host and allowed Orca origin. Expose it only over a private network with
independent access control. The printer UI has its own authentication. The Orca
password does not protect the proxy. Use HTTPS for both origins outside a trusted
local network. The listener forwards the site's root, APIs and WebSocket upgrades.
Keep upstream frame restrictions intact and configure the printer UI to allow
embedding by your Orca origin.

Mount a read-only JSON array over `/opt/orca/bin/www/printer-interfaces.json`,
for example `[{"name":"Workshop","origin":"http://printer.home.arpa:8081"}]`.
Use a distinct hostname for each proxy, separate from Orca. Supply an origin
without a path, trailing slash or credentials. This public file must contain no
secrets. Reload **Device** and select an entry under **Printer interfaces**.

### Isolated plugins and Sync Presets

**File → Plugins → Manage plugins** accepts local PEP 723 Python files up to
8 MiB and self-contained pure Python wheels whose import name matches their
distribution. Review the version, SHA-256 digest, detected capabilities,
permissions and dependencies. Approval runs registration in a disposable
container. A successful install starts disabled. **Enable** makes capabilities
available. Choose the file again to update or reinstall. A failed registration
leaves the previous version intact. Uninstall can retain private storage.

Pages and Scripts run on demand. A plugin has up to 1 MiB of private storage,
including its JSON settings. Each invocation starts a new process. Settings
and installed plugins are shared by users of this slicer. Keep secrets out of
plugin settings. The manager rejects external permissions, native extensions,
external package dependencies and printer agents. Static inspection is
advisory. The container enforces the execution restrictions even for dynamic code.

Enable a **Pipeline** entry for the current process to run a read-only
`posSlice` hook per object after slicing, before G-code export. It receives
the object ID and layer count. Messages appear in job warnings. Other desktop
hook stages, mutable geometry and G-code access are outside this interface.
**Texture displacement** accepts plugin height maps. **Custom build plate**
offers plugin PNG, SVG and STL files for existing printers. Selecting an asset
copies it through the regular editor. Disabling a plugin removes its choices
and skips its hooks without deleting existing project data.

**File → Sync Presets** opens the same manager. Use HTTPS or localhost and
enter an Orca Cloud access token. The token stays in worker memory for at
most 12 hours. Closing the dialog ends the connection when the worker is
reachable. **Refresh** compares subscriptions with installed versions.
Use the official Hub to subscribe. Review and approve a package separately
to install it. Unsubscribe and disconnect leave local files in place. Offline
installations remain usable. A preset pull previews incoming settings and
marks collisions. Save or discard unsaved edits before importing. Rename a
conflict to import a copy. Only checked profiles are sent to the regular
non-overwriting preset importer. No pull deletes or uploads local presets.

The extension manager is optional. Only an operator can provide its private
Unix socket. On a Linux Docker host with Python 3.10+, `packaging` and
`tomli` (Python 3.10 only), run from the repository root with a dedicated
account. That account controls Docker. Prefer a rootless engine. Keep the
manager and its socket inaccessible to other users.

```bash
umask 077
dir="$HOME/.local/share/orca-web/extensions"
mkdir -p "$dir/socket" "$HOME/.config/systemd/user"
docker build -t orca-extension-runner:local -f webui/plugins/Dockerfile.runner webui/plugins
docker image inspect -f 'RUNNER_IMAGE={{.Id}}' orca-extension-runner:local >"$dir/image.env"
install -m 600 webui/plugins/manager.py "$dir/"
install -m 600 webui/plugins/orca-web-extensions.service "$HOME/.config/systemd/user/"
systemctl --user daemon-reload
systemctl --user enable --now orca-web-extensions
```

Mount only `$dir/socket` read-only at `/extensions` in the server and add
`--extensions-socket /extensions/api`. Keep Web UI authentication enabled.
Never mount the Docker socket in the server or runner. Runners get no host
mounts or network and run as a non-root user with a read-only filesystem,
bounded temporary storage, CPU, memory, processes, response size and runtime.
The broker sends just the approved package, its own state and invocation
inputs. Remove the flag to turn off management and hooks. Run the isolated
tests with `cd webui/plugins && python3 -m unittest test_manager` after
building the runner.

### Operator-managed Python plugin pages

**File → Plugins** shows capabilities and versions from the optional worker.
A failed registration appears separately so other plugins remain usable.
**Browse** opens the official Orca Cloud Plugin Hub in a new tab. Visiting the
Hub does not install code. The server operator still controls the worker and
its Python environment.

On Unix, run the optional worker with Python 3.12 and explicitly named, trusted
files. For example, from the repository root in a private runtime directory setup,

```bash
socket_dir=$(mktemp -d)
echo "$socket_dir/pages.sock"
python3 -I webui/plugins/pages.py "$socket_dir/pages.sock" webui/plugins/filament_length.py
```

Pass the printed absolute path to `orca-server --pages-socket PATH` under the same
account. For containers, share just the private socket directory. Use **OrcaSlicer →
Plugin pages** to open the calculator. Omit the flag to disable access. Restart the
worker with a fresh socket directory after changing the plugin list.

Supply one package per PEP 723 file or use `--module import_name` for a package
installed in the worker’s virtual environment. Install dependencies there yourself.
Use unique capability names. The worker calls `on_load` and `on_unload` and supports
versioned JSON configuration and `orca.host.plugin.storage()`. Pass `--data DIR`
to keep private settings across socket directory changes. Each page supplies `get_ui()` and handles messages with
`on_message(data)` and synchronous `self.post_message(value)`. HTML runs in an
opaque iframe with inline resources and the `window.orca` message bridge.
Choose **Run script** to call a Script capability’s `execute()` and display its
ExecutionResult message. Callbacks can be synchronous or asynchronous. Keep them
short because the relay times out after five seconds. A timeout cannot stop
synchronous code. The worker shares plugin state across users. It runs Python with its account's
permissions and has no desktop audit hook or access to desktop GUI and printer APIs. Run under a restricted
account with no printer secrets. Never load untrusted files. This trusted worker accepts only operator-supplied paths.
