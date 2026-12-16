#pragma once

#include <atomic>
#include <filesystem>

namespace Slic3r { namespace Web {
class BambuService;
class Control;

#if defined(__linux__) && defined(__x86_64__)
constexpr bool plugin_supported = true;
#else
constexpr bool plugin_supported = false;
#endif

bool plugin_installed(const std::filesystem::path& data);
void install_plugin(const std::filesystem::path& data);
int plugin_worker(const std::filesystem::path& file);
bool monitor_plugin(const std::filesystem::path& file, BambuService& service, const std::atomic<bool>& stop, Control& control);

}} // namespace Slic3r::Web
