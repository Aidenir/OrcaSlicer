# OrcaSlicer web UI

The browser owns interaction and rendering. A headless C++ server owns each editable
project, its slicing settings and its jobs. This lets several browsers work against
the same server without putting printer credentials, the profile library or a second
implementation of slicing in the client.

## Request and data flow

* The React client uses types generated from [OpenAPI](../../webui/protocol/openapi.yaml).
  Boost.Beast serves the built client and API on one origin. The HTTP layer checks
  access before dispatching requests, including WebSocket upgrades.
* A project has a stable ID and a changing revision. The browser sends operations
  against a revision. The server checks the target before applying edits. Reloading
  the authoritative project after a conflict avoids replaying geometry edits against
  a different mesh. Binary blobs let the viewer reuse unchanged meshes.
* The preset service works with desktop preset bundles and the bundled resources.
  The project header selects the workspace for a settings request. A settings
  generation also protects operations such as editing a matrix whose dimensions
  depend on the current filament and printer selection.
* Slicing runs through libslic3r. Jobs report progress and completion over the
  [event stream](../../webui/protocol/events.md). The browser can query job state
  again after losing a socket. Preview consumes [binary toolpaths](../../webui/protocol/binary.md)
  so individual moves do not have to pass through JSON. Re-slice when geometry or
  settings change before sending a plate.

## Trust and lifetime

The server data directory contains durable projects, settings and private credentials.
It belongs on a persistent volume accessible only to the server operator. Back it up
before replacing the server. Running jobs and in-memory previews cannot be relied on
to survive a restart. The client can reconnect to the same origin after replacement.

The password protects a shared installation. Everyone signed in shares its authority.
Set the initial password on a private connection before exposing a reverse proxy.
The proxy must preserve the external host and origin, forward the scheme and support
WebSocket upgrades. Use TLS outside localhost.

The server connects to printers from its own network. Discovery supplies candidate
addresses. Connecting, uploading files and starting prints are separate operations.
Printer setup and controls depend on launch flags. Vendor networking code runs in a
worker process and requires explicit installation consent. Treat access to the data
directory and permission to install code as privileged.

See the [operator and user guide](../../webui/README.md) for builds, launch flags,
network configuration and editing workflows.
