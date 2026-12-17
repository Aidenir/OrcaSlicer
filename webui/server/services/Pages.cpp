#include "Pages.hpp"
#include "http/HttpServer.hpp"

#include <cstddef>
#include <curl/curl.h>
#include <memory>
#include <nlohmann/json.hpp>
#include <string>

namespace Slic3r { namespace Web {
namespace {
size_t receive(char* data, size_t size, size_t count, void* dest)
{
    auto& out = *static_cast<std::string*>(dest);
    if (out.size() + size * count > 2 * 1024 * 1024)
        return 0;
    try {
        out.append(data, size * count);
    } catch (...) {
        return 0;
    }
    return size * count;
}
} // namespace

void register_pages(HttpServer& server, const std::string& socket)
{
    // Only the operator can select the worker. Never forward cookies, user
    // headers, paths or query strings across the private socket.
    auto request = [socket](const HttpRequest& req) {
        const bool post = req.method == "POST";
        if (socket.empty())
            return post ? HttpResponse::error(404, "disabled", "Pages disabled.") : HttpResponse::json(200, "[]");
        if (post && (req.content_type != "application/json" || req.body.size() > 65536 ||
                     !nlohmann::json::accept(req.body)))
            return HttpResponse::error(400, "message", "Invalid page message.");
        std::string response;
        std::unique_ptr<CURL, decltype(&curl_easy_cleanup)> http(curl_easy_init(), curl_easy_cleanup);
        if (!http || curl_easy_setopt(http.get(), CURLOPT_UNIX_SOCKET_PATH, socket.c_str()) ||
            curl_easy_setopt(http.get(), CURLOPT_PROXY, "") ||
            curl_easy_setopt(http.get(), CURLOPT_URL, "http://localhost/pages") ||
            curl_easy_setopt(http.get(), CURLOPT_WRITEFUNCTION, receive) ||
            curl_easy_setopt(http.get(), CURLOPT_WRITEDATA, &response) ||
            curl_easy_setopt(http.get(), CURLOPT_TIMEOUT, 5L) ||
            curl_easy_setopt(http.get(), CURLOPT_FAILONERROR, 1L) ||
            (post && curl_easy_setopt(http.get(), CURLOPT_POSTFIELDS, req.body.c_str())) ||
            curl_easy_perform(http.get()) || !nlohmann::json::accept(response))
            return HttpResponse::error(502, "worker", "Page worker unavailable.");
        return HttpResponse::json(200, response);
    };
    server.route("GET", "/api/v1/pages", request);
    server.route("POST", "/api/v1/pages", request);
}
}} // namespace Slic3r::Web
