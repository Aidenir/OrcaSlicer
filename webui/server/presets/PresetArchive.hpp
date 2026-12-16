#pragma once

#include <string>
#include <vector>

namespace Slic3r {
class PresetBundle;

namespace Web {
// Managed assets use only a digest and a supported extension, never a client file path.
std::string store_bed_asset(const std::string& extension, const std::string& bytes);
std::string bed_asset_name(const std::string& name);
std::string read_bed_asset(const std::string& name);

// A ZIP of desktop preset JSON files. No physical printers or account data.
std::string export_presets(const PresetBundle& bundle);
std::vector<std::string> read_presets(const std::string& bytes);
}
}
