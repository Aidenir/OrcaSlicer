#include "SchemaService.hpp"

#include "http/HttpServer.hpp"
#include "schema/ConfigSchema.hpp"

#include <memory>
#include <string>

namespace Slic3r { namespace Web {

void register_schema_service(HttpServer& server)
{
    // The option table is fixed for the life of the process.
    auto schema = std::make_shared<const std::string>(config_schema().dump());
    server.route("GET", "/api/v1/schema/config", [schema](const HttpRequest&) { return HttpResponse::json(200, *schema); });
}

}} // namespace Slic3r::Web
