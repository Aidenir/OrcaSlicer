#pragma once

#include <filesystem>
#include <functional>
#include <nlohmann/json.hpp>
#include <string>

namespace Slic3r { namespace Web {

class HttpServer;
class JobRegistry;

// Matrix request path, bearer token and optional POST payload.
using ElegooRequest = std::function<nlohmann::json(const std::string&, const std::string&, const nlohmann::json&)>;
void register_elegoo_cloud(HttpServer& server, JobRegistry& jobs, const std::filesystem::path& data, ElegooRequest request = {});

}} // namespace Slic3r::Web
