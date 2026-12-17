#pragma once

#include <string>
#include <nlohmann/json_fwd.hpp>

namespace Slic3r { namespace Web {
class HttpServer;
nlohmann::json run_layer_hooks(const std::string& socket, const nlohmann::json& job);
void register_pages(HttpServer& server, const std::string& socket, const std::string& extensions = {});
}} // namespace Slic3r::Web
