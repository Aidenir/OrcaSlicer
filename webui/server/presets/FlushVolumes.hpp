#pragma once

// The desktop's flush volume calculation (ported/FlushVolumes.cpp).

#include <optional>
#include <string>
#include <vector>

namespace Slic3r {
class PresetBundle;

namespace Web {
struct Rgba
{
    unsigned char r, g, b, a;
};

// What a printer changes about the calculation.
struct FlushRules
{
    std::optional<int> (*fixed_volume)(const Rgba& from, const Rgba& to); // instead of the calculated volume
};

// The colours of a filament slot: several for a multi-colour filament.
std::vector<std::string> slot_colours(const PresetBundle& bundle, size_t slot);
bool                     is_support_filament(const PresetBundle& bundle, size_t slot);

// Recalculates the project's flush volumes from and to every slot marked in `changed`.
std::vector<double> calculated_flush_volumes(const PresetBundle& bundle, const std::vector<bool>& changed, const FlushRules& rules);
}
}
