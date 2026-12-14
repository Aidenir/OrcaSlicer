# Config schema

The metadata of every OrcaSlicer setting, generated from libslic3r's option table
(`print_config_def`, `src/libslic3r/PrintConfig.cpp`) so the web client can build its settings UI
from data and pick up new settings with each upstream merge. The server answers it at
`GET /api/v1/schema/config`; `schema_dump [file]` writes the same JSON (build target
`webui_config_schema` writes `<build>/webui/config-schema.json`).

```json
{
  "format": 1,
  "version": "2.6.0-dev",
  "options": {
    "layer_height": {
      "type": "float", "label": "Layer height", "full_label": "", "category": "Quality",
      "tooltip": "…", "sidetext": "mm", "mode": "simple", "printer_technology": "FFF",
      "nullable": false, "default": "0.2", "min": 0, "presets": ["print"]
    }
  }
}
```

`format` changes only when a field changes meaning or is removed; new fields can appear without it.
`version` is the OrcaSlicer version the schema came from. Options are keyed by their config key.

## Fields of an option

Always present:

| Field | Meaning |
|---|---|
| `type` | `float`, `int`, `string`, `percent`, `float_or_percent`, `point`, `point3`, `bool`, `enum`, and the vector forms `floats`, `ints`, `strings`, `percents`, `floats_or_percents`, `points`, `bools`, `enums`; also `points_groups`, `ints_groups`, and `none` for an option with no value. |
| `label`, `full_label` | The field's label, and the longer one used where the option stands alone (per-object settings). English msgids: translate them with the desktop's catalogs. |
| `category` | The group the option belongs to in the per-object "add setting" menus (msgid). |
| `tooltip`, `sidetext` | Help text, and the unit shown after the field (msgids). |
| `mode` | The least detailed settings view that shows it: `simple`, `advanced`, `expert`, `develop`. |
| `printer_technology` | `FFF`, `SLA`, `any`, or `unknown` when unset. |
| `nullable` | Whether values may be `nil` (vector options that a filament can leave to the printer). |
| `default` | The default, serialized as in preset files (`"0.2"`, `"15%"`, `"0.4,0.4"`, `"rectilinear"`), or `null` when the option has none. |
| `presets` | Which presets hold the option: any of `print`, `filament`, `printer`. Empty for options that are not saved in a preset (command-line or per-object only). |

Present only when they apply:

| Field | Meaning |
|---|---|
| `min`, `max` | Limits of a numeric value. |
| `max_literal` | Percent types: a value above this without `%` is probably a missing `%`. |
| `enum_values`, `enum_labels` | Values offered in a combo box, and their labels (msgids). For `enum` the value must be one of them; with `gui_type` `i_enum_open`/`f_enum_open` they are suggestions. |
| `gui_type` | How the desktop edits it: `i_enum_open`, `f_enum_open`, `color`, `select_open`, `slider`, `legend`, `one_string`, `plugin_picker`, `plugin_config`, `printer_agent_select`, `curve`. |
| `gui_flags` | `serialized` (a vector edited as one `;`-separated string) and/or `show_value`. |
| `ratio_over` | For `float_or_percent`: the option a percentage is taken of. |
| `aliases`, `shortcut` | Legacy names, and the options a "shortcut" option sets together. |
| `plugin_type` | Capability type of a plugin-backed option. |
| `multiline`, `full_width`, `is_code`, `readonly`, `height`, `width` | Text field layout hints. |
| `per_extruder` | `true` for printer options with one value per extruder (`nozzle_diameter`, retraction, …). |

An option type or GUI type added upstream that the schema does not know makes `schema_dump` fail,
so the schema and the client are updated together.
