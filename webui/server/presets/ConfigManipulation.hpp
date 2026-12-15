#pragma once

#include <nlohmann/json_fwd.hpp>

namespace Slic3r {
class DynamicPrintConfig;
class PresetBundle;

namespace Web {
// Evaluate on a copy for reads. Edits keep the desktop's automatic corrections.
void process_toggles(PresetBundle& bundle, DynamicPrintConfig& config, nlohmann::json& out, bool is_global_config = true);
bool update_process(PresetBundle& bundle, DynamicPrintConfig& config, const nlohmann::json& answers, nlohmann::json& question);
}
}
