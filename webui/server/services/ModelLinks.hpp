#pragma once

#include <functional>
#include <string>
#include <nlohmann/json.hpp>

namespace Slic3r::Web {
class HttpServer;

// HTTPS transport, also used to replay provider responses in offline tests.
using ModelFetch = std::function<std::string(const std::string& url, const std::string& bearer, const nlohmann::json& post, bool binary)>;
void register_model_links(HttpServer& server, ModelFetch fetch = {});
} // namespace Slic3r::Web
