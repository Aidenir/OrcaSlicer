#pragma once

#include <chrono>
#include <cstddef>
#include <cstdint>
#include <filesystem>
#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <utility>
#include <vector>

namespace Slic3r { namespace Web {

struct HttpRequest
{
    std::string method; // "GET", "POST", …
    std::string path;   // the target without its query, still percent-encoded
    std::string query;  // what followed '?', without it
    std::string content_type;
    std::string body;
};

struct HttpResponse
{
    unsigned    status       = 200;
    std::string content_type = "application/json";
    std::string body;
    std::vector<std::pair<std::string, std::string>> headers; // extra header fields

    static HttpResponse json(unsigned status, std::string body) { return {status, "application/json", std::move(body), {}}; }
    // {"error": code, "message": message}, the shape of every API error.
    static HttpResponse error(unsigned status, const std::string& code, const std::string& message);
};

// The orca-server HTTP front: exact-path API routes under /api/, everything else served from the
// static root (the built web client). I/O runs asynchronously on a few threads; handlers run on
// those threads too, so a handler that has slow work to do starts a job and returns at once.
class HttpServer
{
public:
    using Handler = std::function<HttpResponse(const HttpRequest&)>;

    struct Options
    {
        std::string                          address = "127.0.0.1";
        uint16_t                             port    = 8080; // 0 picks a free port
        std::optional<std::filesystem::path> static_root;
        int                                  threads  = 2;
        std::size_t                          max_body = 64u << 20;
        std::chrono::seconds                 timeout{30}; // to read a request, or to write a reply
        std::function<void(const std::string&)> on_error; // connection-level failures, for the log
    };

    explicit HttpServer(Options options);
    ~HttpServer();
    HttpServer(const HttpServer&)            = delete;
    HttpServer& operator=(const HttpServer&) = delete;

    // Registers a handler for one method and one exact path, such as ("GET", "/api/v1/health").
    // Call before start().
    void route(const std::string& method, const std::string& path, Handler handler);

    // Binds, listens and starts the I/O threads. False, with the reason in `error`, when it cannot.
    bool start(std::string& error);
    // Stops accepting, drops open connections and joins the I/O threads. Safe to call twice.
    void stop();
    uint16_t port() const;

    struct Impl; // public only so the connection code in HttpServer.cpp can name it

private:
    std::unique_ptr<Impl> m_impl;
};

}} // namespace Slic3r::Web
