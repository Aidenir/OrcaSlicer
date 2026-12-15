# Events

The server tells the client what changes, without being asked, over one WebSocket at
`/api/v1/events`. The client sends nothing on it. A plain HTTP request there answers 426.

## Messages

Each message is a JSON object:

```json
{"seq": 12, "type": "job.progress", "data": {"id": "3", "percent": 40, "message": "Generating perimeters"}}
```

`seq` numbers the events from 1 in the order the server published them; every client sees the same
numbers in the same order.

## Connecting and catching up

On connecting, a client is sent `hello`, with the number of the latest event:

```json
{"seq": 12, "type": "hello", "data": {"resync": false}}
```

`hello` is not an event: it does not take a number of its own. A client that reconnects passes the
last number it saw, `/api/v1/events?since=12`. The server then sends the events it missed, in order,
before `hello`, so a client knows it is up to date once `hello` arrives. The server keeps only the
latest events (512). When some of the missed ones are gone, or `since` is from an earlier run of
the server, `hello` says `"resync": true` and nothing is replayed: the client fetches the state it
shows afresh, as on its first connection.

A client that reads too slowly, more than 1024 messages behind, is disconnected with close code
1013 (try again later); it reconnects with `since` like any other.

## Types

### Jobs

Long-running work the client starts and watches, such as slicing a plate. A job is also read and
cancelled over REST: `GET /api/v1/jobs`, `GET /api/v1/jobs/{id}`, `POST /api/v1/jobs/{id}/cancel`
([openapi.yaml](openapi.yaml)); `data` of `job.started` and `job.finished` is the job as those return
it.

| Type | `data` |
|---|---|
| `job.started` | the job, `state` `running` |
| `job.progress` | `id`, `percent` (0–100), `message`. Sent at most every 50 ms, besides changes of message, so the last percent before `job.finished` may not be sent. |
| `job.warning` | `id`, `warning`: an object whose shape depends on the job's kind |
| `job.finished` | the job, `state` `done` (with `result`), `failed` (with `error`) or `cancelled` |

Cancelling asks the job's work to stop. It ends as `cancelled` once it has, or as `done` if it
finished first.

### Presets

| Type | `data` |
|---|---|
| `presets.changed` | `{}`. The selection or the installed printers changed; `GET /api/v1/presets` has the new state. |

### Projects

| Type | `data` |
|---|---|
| `project.changed` | `id`, `revision`. A project was opened or changed; `GET /api/v1/projects/{id}` has its scene graph. |
| `project.removed` | `id`. A project was closed. |

### Bambu printers

`bambu.status` carries a device `id`, `simulated`, a per-device `revision` and a flat `patch`
of changed [BambuStatus](openapi.yaml) fields. Subscribe before fetching
`GET /api/v1/bambu/devices`. Ignore revisions already in the snapshot, update its state with
each consecutive patch and fetch a fresh snapshot on a gap or reconnect. Missing fields keep
their previous values. Identical reports do not increment the revision.

```json
{"seq":3,"type":"bambu.status","data":{"id":"replay","simulated":true,"revision":3,"patch":{"gcode_state":"RUNNING","percent":20,"remaining_seconds":240,"layer_num":10,"total_layer_num":50}}}
```

An AMS inventory update replaces the entire `slots` array. A missing `slots` field keeps the
last inventory. An empty array clears it. Each loaded spool has a zero-based slot number
(`4 * unit + tray`) and a material type. Color and remaining percentage are optional.
The print dialog refreshes the device snapshot after an inventory event. The read-only
`POST /api/v1/projects/{id}/bambu/check` operation also checks the reviewed inventory
and slice IDs before returning per-plate mappings. For a LAN source, the server also requires an online connection. No operation is sent to the printer.

When `replace` is true, discard the previous state and use the patch as a complete
snapshot. This happens on replay restart. The client applies consecutive events to
the Device tab and print review cache, and reloads the snapshot for a revision gap.
An explicit empty `hms` list clears prior alerts. Each alert contains the desktop's
16-digit hexadecimal code and severity, with a description when a catalog matches.

For a configured LAN monitor, events use `id: "lan"` and `simulated: false`.
The connection moves from `connecting` to `waiting` after subscription, then
`online` on a recognized report. A disconnect (`offline`) or permission failure
(`refused`) replaces the previous readings. A version report can add `firmware`.
