#include "HealthService.hpp"

#include "http/HttpServer.hpp"

#include "libslic3r/PrintConfig.hpp"
#include "libslic3r_version.h"

#include "WebCommit.h"

#include <nlohmann/json.hpp>

namespace Slic3r { namespace Web {

void register_health_service(HttpServer& server)
{
    server.route("GET", "/api/v1/health", [](const HttpRequest&) {
        const nlohmann::json body{
            {"status", "ok"},
            {"app", SLIC3R_APP_NAME},
            {"version", SoftFever_VERSION},
            {"build_id", SLIC3R_BUILD_ID},
            {"commit", ORCA_WEB_COMMIT},
            {"api", "v1"},
            // Read from libslic3r's option table, so a working answer proves the engine is linked.
            {"config_options", print_config_def.options.size()},
        };
        return HttpResponse::json(200, body.dump());
    });
}

}} // namespace Slic3r::Web
