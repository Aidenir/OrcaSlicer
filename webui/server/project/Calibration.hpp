#pragma once
#include "ProjectOps.hpp"
#include "libslic3r/calib.hpp"

namespace Slic3r::Web {
// Key by object ID so moving or renumbering plates never applies a calibration ramp to a different object.
using Towers = std::map<size_t, Calib_Params>;
void generate_calibration(const Calibrate&, Model&, int& plates, Towers&, const DynamicPrintConfig&);
void configure_calibration(const Calib_Params&, DynamicPrintConfig&);
} // namespace Slic3r::Web
