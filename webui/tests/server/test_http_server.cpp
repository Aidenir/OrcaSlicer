#include "http/HttpServer.hpp"
#include "webui_test_utils.hpp"

#include <boost/asio/connect.hpp>
#include <boost/asio/io_context.hpp>
#include <boost/asio/ip/tcp.hpp>
#include <boost/beast/core/flat_buffer.hpp>
#include <boost/beast/core/tcp_stream.hpp>
#include <boost/beast/http/empty_body.hpp>
#include <boost/beast/http/field.hpp>
#include <boost/beast/http/message.hpp>
#include <boost/beast/http/parser.hpp>
#include <boost/beast/http/read.hpp>
#include <boost/beast/http/string_body.hpp>
#include <boost/beast/http/verb.hpp>
#include <boost/beast/http/write.hpp>
#include <catch2/catch_test_macros.hpp>
#include <nlohmann/json.hpp>

#include <cstdint>
#include <memory>
#include <stdexcept>
#include <string>
#include <utility>

using namespace Slic3r::Web;
namespace beast = boost::beast;
namespace http  = boost::beast::http;
using tcp       = boost::asio::ip::tcp;

namespace {

struct Reply
{
    unsigned    status = 0;
    std::string content_type;
    std::string allow;
    std::string content_length;
    std::string body;
};

// One request over a fresh connection to the server on 127.0.0.1.
Reply fetch(uint16_t port, http::verb method, const std::string& target, const std::string& body = {})
{
    boost::asio::io_context ioc;
    beast::tcp_stream       stream(ioc);
    stream.connect(tcp::endpoint(boost::asio::ip::make_address("127.0.0.1"), port));

    http::request<http::string_body> req{method, target, 11};
    req.set(http::field::host, "127.0.0.1");
    if (!body.empty())
        req.set(http::field::content_type, "application/json");
    req.body() = body;
    req.prepare_payload();
    http::write(stream, req);

    beast::flat_buffer                        buffer;
    http::response_parser<http::string_body> parser;
    parser.body_limit(64u << 20);
    parser.skip(method == http::verb::head);
    http::read(stream, buffer, parser);
    const auto& res = parser.get();

    beast::error_code ec;
    stream.socket().shutdown(tcp::socket::shutdown_both, ec);
    return {res.result_int(), std::string(res[http::field::content_type]), std::string(res[http::field::allow]),
            std::string(res[http::field::content_length]), res.body()};
}

// A running server with a static root and a few API routes.
struct RunningServer
{
    webui_test::TempDir         www;
    std::unique_ptr<HttpServer> server;

    explicit RunningServer(std::size_t max_body = 1u << 20)
    {
        www.write("index.html", "<!DOCTYPE html><title>t</title>");
        www.write("app.js", "console.log(1);");

        HttpServer::Options options;
        options.port        = 0;
        options.static_root = www.path;
        options.max_body    = max_body;
        server              = std::make_unique<HttpServer>(options);
        server->route("GET", "/api/v1/ping", [](const HttpRequest& req) {
            return HttpResponse::json(200, nlohmann::json{{"pong", true}, {"query", req.query}}.dump());
        });
        server->route("POST", "/api/v1/echo", [](const HttpRequest& req) {
            return HttpResponse{201, req.content_type, req.body, {}};
        });
        server->route("GET", "/api/v1/broken", [](const HttpRequest&) -> HttpResponse { throw std::runtime_error("it broke"); });

        std::string error;
        if (!server->start(error))
            throw std::runtime_error(error);
    }

    uint16_t port() const { return server->port(); }
};

} // namespace

TEST_CASE("A registered route answers with its handler's reply", "[HttpServer]")
{
    RunningServer s;
    REQUIRE(s.port() != 0);
    const Reply reply = fetch(s.port(), http::verb::get, "/api/v1/ping?x=1");
    CHECK(reply.status == 200);
    CHECK(reply.content_type == "application/json");
    const auto json = nlohmann::json::parse(reply.body);
    CHECK(json["pong"] == true);
    CHECK(json["query"] == "x=1");
}

TEST_CASE("A handler receives the request body and content type", "[HttpServer]")
{
    RunningServer s;
    const Reply   reply = fetch(s.port(), http::verb::post, "/api/v1/echo", R"({"a":1})");
    CHECK(reply.status == 201);
    CHECK(reply.content_type == "application/json");
    CHECK(reply.body == R"({"a":1})");
}

TEST_CASE("An unknown API path answers 404 with a JSON error", "[HttpServer]")
{
    RunningServer s;
    const Reply   reply = fetch(s.port(), http::verb::get, "/api/v1/nothing");
    CHECK(reply.status == 404);
    CHECK(nlohmann::json::parse(reply.body)["error"] == "not_found");
}

TEST_CASE("Another method on a known API path answers 405 and lists the allowed ones", "[HttpServer]")
{
    RunningServer s;
    const Reply   reply = fetch(s.port(), http::verb::delete_, "/api/v1/ping");
    CHECK(reply.status == 405);
    CHECK(reply.allow == "GET, HEAD");
    CHECK(nlohmann::json::parse(reply.body)["error"] == "method_not_allowed");
}

TEST_CASE("A handler that throws answers 500 with the exception's message", "[HttpServer]")
{
    RunningServer s;
    const Reply   reply = fetch(s.port(), http::verb::get, "/api/v1/broken");
    CHECK(reply.status == 500);
    CHECK(nlohmann::json::parse(reply.body)["message"] == "it broke");
}

TEST_CASE("Static files are served with their content type", "[HttpServer]")
{
    RunningServer s;
    const Reply   js = fetch(s.port(), http::verb::get, "/app.js");
    CHECK(js.status == 200);
    CHECK(js.content_type == "text/javascript; charset=utf-8");
    CHECK(js.body == "console.log(1);");

    const Reply route = fetch(s.port(), http::verb::get, "/prepare");
    CHECK(route.status == 200);
    CHECK(route.content_type == "text/html; charset=utf-8");
}

TEST_CASE("Static requests outside the root or for missing assets answer 404", "[HttpServer]")
{
    RunningServer s;
    CHECK(fetch(s.port(), http::verb::get, "/../secret.txt").status == 404);
    CHECK(fetch(s.port(), http::verb::get, "/%2e%2e/secret.txt").status == 404);
    CHECK(fetch(s.port(), http::verb::get, "/missing.css").status == 404);
}

TEST_CASE("Writing to a static path answers 405", "[HttpServer]")
{
    RunningServer s;
    const Reply   reply = fetch(s.port(), http::verb::post, "/app.js", "{}");
    CHECK(reply.status == 405);
    CHECK(reply.allow == "GET, HEAD");
}

TEST_CASE("HEAD answers the length of the GET body without the body", "[HttpServer]")
{
    RunningServer s;
    const Reply   file = fetch(s.port(), http::verb::head, "/app.js");
    CHECK(file.status == 200);
    CHECK(file.content_length == std::to_string(std::string("console.log(1);").size()));
    CHECK(file.body.empty());

    const Reply api = fetch(s.port(), http::verb::head, "/api/v1/ping");
    CHECK(api.status == 200);
    CHECK(api.body.empty());
}

TEST_CASE("A body over the limit answers 413", "[HttpServer]")
{
    RunningServer s(16);
    const Reply   reply = fetch(s.port(), http::verb::post, "/api/v1/echo", std::string(100, 'x'));
    CHECK(reply.status == 413);
}

TEST_CASE("One connection carries several requests", "[HttpServer]")
{
    RunningServer           s;
    boost::asio::io_context ioc;
    beast::tcp_stream       stream(ioc);
    stream.connect(tcp::endpoint(boost::asio::ip::make_address("127.0.0.1"), s.port()));
    beast::flat_buffer buffer;
    unsigned           ok = 0;
    for (int i = 0; i < 3; ++i) {
        http::request<http::empty_body> req{http::verb::get, "/api/v1/ping", 11};
        req.set(http::field::host, "127.0.0.1");
        http::write(stream, req);
        http::response<http::string_body> res;
        http::read(stream, buffer, res);
        ok += res.result_int() == 200 ? 1 : 0;
    }
    CHECK(ok == 3);
}

TEST_CASE("Start reports an address it cannot listen on", "[HttpServer]")
{
    HttpServer::Options options;
    options.address = "not an address";
    HttpServer  server(options);
    std::string error;
    CHECK_FALSE(server.start(error));
    CHECK_FALSE(error.empty());
}

TEST_CASE("Stop can be called twice and the port is free afterwards", "[HttpServer]")
{
    RunningServer  s;
    const uint16_t port = s.port();
    s.server->stop();
    s.server->stop();

    HttpServer::Options options;
    options.port = port;
    HttpServer  again(options);
    std::string error;
    CHECK(again.start(error));
    again.stop();
}
