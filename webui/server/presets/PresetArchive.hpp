#pragma once

#include <string>
#include <vector>

namespace Slic3r {
class PresetBundle;

namespace Web {
// A ZIP of desktop preset JSON files. No physical printers or account data.
std::string export_presets(const PresetBundle& bundle);
std::vector<std::string> read_presets(const std::string& bytes);
}
}
