#pragma once
// A plate's layer codes (Model::plates_custom_gcodes, the desktop's layer slider ticks) as JSON, in the
// shape libslic3r's CustomGCode::Info::from_json reads: {"mode", "gcodes": [{"print_z", "type",
// "extruder", "color", "extra"}]}, with the desktop's names for the mode and the types.
#include "libslic3r/CustomGCode.hpp"

#include <nlohmann/json.hpp>

#include <optional>
#include <string>

namespace Slic3r { namespace Web {

nlohmann::json custom_gcodes_json(const CustomGCode::Info& info);

// Nothing, with the reason in `error`, when the JSON is not such an object: an unknown type or mode, a
// height that is not a positive number, a filament from 0, a field of the wrong kind.
std::optional<CustomGCode::Info> parse_custom_gcodes(const nlohmann::json& json, std::string& error);

}} // namespace Slic3r::Web
