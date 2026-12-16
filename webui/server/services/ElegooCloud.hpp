#pragma once

#include <filesystem>
#include <functional>
#include <nlohmann/json.hpp>
#include <string>

namespace Slic3r { namespace Web {

class HttpServer;
class JobRegistry;
class JobContext;
class SliceService;
class PresetService;

// Matrix request path, bearer token and optional POST payload.
using ElegooRequest = std::function<nlohmann::json(const std::string&, const std::string&, const nlohmann::json&)>;
using ElegooUpload = std::function<void(const std::string&, const std::string&, JobContext&)>;
struct ElegooLive {
    using Json = nlohmann::json;
    std::function<Json(const Json&)> prepare;
    std::function<std::string(const Json&, const std::string&, ElegooUpload)> submit;
};
ElegooLive elegoo_live(SliceService& slicing, PresetService& presets);
void register_elegoo_cloud(HttpServer& server, JobRegistry& jobs, const std::filesystem::path& data, ElegooRequest request = {}, ElegooLive live = {});

}} // namespace Slic3r::Web
