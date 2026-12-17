#pragma once

#include <string>

namespace Slic3r { namespace Web {
class HttpServer;
void register_pages(HttpServer& server, const std::string& socket);
}} // namespace Slic3r::Web
