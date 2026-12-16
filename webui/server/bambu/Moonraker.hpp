#pragma once
#include <filesystem>
#include <string>

namespace Slic3r { namespace Web {
class JobContext;
void moonraker_identify(const std::string& ip, int port, const std::string& key);
void moonraker_upload(const std::filesystem::path& file, const std::string& path, const std::string& name, JobContext& ctx);
}}
