#pragma once

#include <string>

namespace Slic3r {
class ConfigBase;

namespace Web {
// The prime tower sets the print speed back to 100% at every filament change, which undoes a speed chosen
// on the Centauri Carbon 2. Comments those lines out in place, keeping every line's offset. Other printers'
// G-code and the user's custom G-code are left alone.
void keep_print_speed(const ConfigBase& config, const std::string& gcode_path);
}
}
