#pragma once

namespace Slic3r { namespace Web {

class HttpServer;

// GET /api/v1/health: the server is up, which build it is, and that the slicing engine is linked.
void register_health_service(HttpServer& server);

}} // namespace Slic3r::Web
