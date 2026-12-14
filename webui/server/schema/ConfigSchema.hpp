#pragma once

#include <nlohmann/json.hpp>

namespace Slic3r {
class ConfigOptionDef;
}

namespace Slic3r { namespace Web {

// The version of the config schema's format. Raise it when a field changes meaning or goes away;
// adding a field does not need it.
constexpr int CONFIG_SCHEMA_FORMAT = 1;

// The metadata of every option in print_config_def, for the web client to build its settings UI
// from: {"format", "version", "options": {key: {...}}}. Labels, tooltips and enum labels are the
// English msgids, which the client translates with the desktop's catalogs. Defaults are serialized
// as in preset files. webui/protocol/config-schema.md describes each field.
nlohmann::json config_schema();

// One option's entry of config_schema(), without its preset membership.
nlohmann::json option_schema(const ConfigOptionDef& def);

}} // namespace Slic3r::Web
