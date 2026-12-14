#pragma once

namespace Slic3r { namespace Web {

class HttpServer;

// GET /api/v1/schema/config: config_schema(), built once.
void register_schema_service(HttpServer& server);

}} // namespace Slic3r::Web
