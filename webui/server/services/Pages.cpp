#include "Pages.hpp"
#include "http/HttpServer.hpp"

#include <cstddef>
#include <curl/curl.h>
#include <memory>
#include <nlohmann/json.hpp>
#include <string>
#include <stdexcept>
#include <utility>

namespace Slic3r { namespace Web {
namespace {
struct Reply {
    std::string data;
    size_t limit;
};

size_t receive(char* data, size_t size, size_t count, void* dest)
{
    auto& reply = *static_cast<Reply*>(dest);
    auto& out = reply.data;
    if (size && count > (reply.limit - out.size()) / size)
        return 0;
    try {
        out.append(data, size * count);
    } catch (...) {
        return 0;
    }
    return size * count;
}

HttpResponse call_worker(const HttpRequest& req, const std::string& socket, bool managed)
{
    const bool post = req.method == "POST";
    if (managed && socket.empty())
        return HttpResponse::json(200, R"({"disabled":true})");
    if (socket.empty())
        return post ? HttpResponse::error(404, "disabled", "Pages disabled.") : HttpResponse::json(200, "[]");
    if (post && (req.content_type != "application/json" || req.body.size() > (managed ? 12u << 20 : 65536u) ||
                 !nlohmann::json::accept(req.body)))
        return HttpResponse::error(400, "message", "Invalid page message.");
    Reply response{{}, managed ? 18u << 20 : 2u << 20};
    std::unique_ptr<CURL, decltype(&curl_easy_cleanup)> http(curl_easy_init(), curl_easy_cleanup);
    if (!http || curl_easy_setopt(http.get(), CURLOPT_UNIX_SOCKET_PATH, socket.c_str()) ||
        curl_easy_setopt(http.get(), CURLOPT_PROXY, "") ||
        curl_easy_setopt(http.get(), CURLOPT_URL, managed ? "http://localhost/extensions" : "http://localhost/pages") ||
        curl_easy_setopt(http.get(), CURLOPT_WRITEFUNCTION, receive) ||
        curl_easy_setopt(http.get(), CURLOPT_WRITEDATA, &response) ||
        curl_easy_setopt(http.get(), CURLOPT_TIMEOUT, managed ? 35L : 5L) ||
        curl_easy_setopt(http.get(), CURLOPT_FAILONERROR, 1L) ||
        (post && curl_easy_setopt(http.get(), CURLOPT_POSTFIELDS, req.body.c_str())) ||
        curl_easy_perform(http.get()) || !nlohmann::json::accept(response.data))
        return HttpResponse::error(502, "worker", "Page worker unavailable.");
    return {200, "application/json", std::move(response.data), {{"Cache-Control", "no-store"}}};
}
} // namespace

nlohmann::json run_layer_hooks(const std::string& socket, const nlohmann::json& job)
{
    HttpRequest req;
    req.method = "POST";
    req.content_type = "application/json";
    req.body = job.dump();
    const auto response = call_worker(req, socket, true);
    if (response.status != 200)
        throw std::runtime_error("Slicing plugin worker unavailable.");
    auto result = nlohmann::json::parse(response.body);
    if (!result.contains("messages") || !result["messages"].is_array())
        throw std::runtime_error("Slicing plugin failed.");
    return result.at("messages");
}

void register_pages(HttpServer& server, const std::string& pages, const std::string& extensions)
{
    // Only the operator can select the worker. Never forward cookies, user
    // headers, paths or query strings across the private socket.
    auto request = [pages, extensions](const HttpRequest& req) -> HttpResponse {
        const bool managed = req.path == "/api/v1/extensions";
        const auto& socket = managed ? extensions : pages;
        return call_worker(req, socket, managed);
    };
    server.route("POST", "/api/v1/extensions", request);
    server.route("GET", "/api/v1/pages", request);
    server.route("POST", "/api/v1/pages", request);
}
}} // namespace Slic3r::Web
