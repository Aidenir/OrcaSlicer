#pragma once

#include <filesystem>
#include <string>

namespace Slic3r { namespace Web {

class JobContext;
inline constexpr char centauri_model[] = "elegoo-elegoo-centauri-carbon-2";
std::string centauri_identify(const std::string& ip, const std::string& token);
void centauri_upload(const std::filesystem::path& config, const std::string& path, const std::string& name, JobContext& ctx);

}} // namespace Slic3r::Web
