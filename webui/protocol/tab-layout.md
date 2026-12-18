# Tab layout

The layout of the desktop's settings tabs (Process, Filament, Printer, Plate), extracted from the
code that builds them in `src/slic3r/GUI/Tab.cpp` by `webui/tools/tab_layout_extract.py`. The web
client renders its settings tabs from it, so pages, groups and the order of settings match the
desktop and follow it through upstream merges. Each option's type, label and limits come from the
[config schema](config-schema.md); this file only says where options go.

```bash
python3 webui/tools/tab_layout_extract.py --schema build/webui/config-schema.json --output tab-layout.json
```

The printer extruder page expands the Retraction and Z-Hop lists in
`src/libslic3r/PublishSettings.cpp` into individual indexed options. For keys in
`variant_keys`, the printer config maps the physical extruder to its setting index
through `variant_indices`.

The extractor reads the build functions statement by statement. Layout calls are followed; known
behaviour (change handlers, validation callbacks) is skipped by the patterns in
`webui/tools/tab_layout_overrides.json`. Any other statement, an undescribed custom widget, or (with
`--schema`) an option key that is not a setting stops it with a list of what it did not understand.
Fix that by teaching the extractor the construct or by adding to the overrides; never by dropping
the check.

```json
{
  "format": 1,
  "source": "src/slic3r/GUI/Tab.cpp",
  "widgets": { "printable_area": "Bed shape: opens the bed shape dialog, …" },
  "tabs": {
    "print": {
      "functions": ["TabPrint::build"],
      "pages": [
        { "title": "Quality", "icon": "custom-gcode_quality", "groups": [
          { "title": "Layer height", "icon": "param_layer_height", "lines": [
            { "options": [{ "key": "layer_height" }], "wiki": "quality_settings_layer_height" }
          ] }
        ] }
      ]
    }
  }
}
```

Tabs: `print`, `filament`, `printer` and `plate`. The desktop's per-object and per-layer settings
(`TabPrintModel`, `TabPrintLayer`) reuse the print tab's pages, keeping only the options an object
can override, so they need no layout of their own.

Pages, groups and lines appear in the order the desktop shows them. Titles and labels are English
msgids; icons name SVGs in `resources/images`.

## A line

| Field | Meaning |
|---|---|
| `options` | The settings on the line, left to right: `key`, and where the desktop gives one, `index` (an element of a vector setting: a number, or `"extruder"` for the extruder selected on the page). `hints` carries layout hints set for this line only (`full_width`, `is_code`, `multiline`, `height`, `width`). `gui_only` marks a stand-in that is not a setting (`extruders_count`, `imex_pre_slice_warnings`). |
| `label`, `tooltip` | A multi-option line's own label and tooltip. Without them, a line shows its single option's label. |
| `label_option`, `tooltip_option` | The label or tooltip is the named option's own. |
| `label_from` | `full_label`: the line is labelled with its option's `full_label`. |
| `wiki` | The wiki page (and `#anchor`) the line's help link opens. |
| `widget` | The line is drawn by a custom editor, not by fields: the key of `widgets`, which describes it. Widgets of a whole line are named `line:<label>`. |
| `full_width` | The line spans the whole page width. |
| `overrides` | `printer` or `print`: a filament setting that overrides the printer's or process's value; the desktop puts a check box before it that turns the override on. |
| `separator` | A separator line, with no options. |
| `when` | The C++ conditions the line is built under, beyond those of its group or page. For a reader porting the visibility rules (M3-3), not for evaluation: some are build-time guards. Groups and pages can carry `when` too. |

A group can carry `hide_labels`: its lines show no labels.
