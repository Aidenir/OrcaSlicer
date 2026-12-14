#pragma once

namespace Slic3r {

class AppConfig;

namespace Web {

// Bring data_dir()/system in line with the vendors `app_config` enables: install the wanted vendors the
// resources ship at a newer version, and remove the vendors no longer wanted. The desktop app does
// this at startup (PresetUpdater); the server does it before each load of the presets.
// Implemented in ported/PresetUpdater.cpp.
void check_installed_vendor_profiles(const AppConfig& app_config);

}} // namespace Slic3r::Web
