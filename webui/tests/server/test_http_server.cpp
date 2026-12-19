#include "http/HttpServer.hpp"
#include "http_test_client.hpp"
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
#include <fstream>
#include <memory>
#include <stdexcept>
#include <string>
#include <utility>

using namespace Slic3r::Web;
namespace beast = boost::beast;
namespace http  = boost::beast::http;
using tcp       = boost::asio::ip::tcp;

using webui_test::fetch;
using webui_test::Reply;

namespace {

// A running server with a static root and a few API routes.
struct RunningServer
{
    webui_test::TempDir         www;
    std::unique_ptr<HttpServer> server;

    explicit RunningServer(std::size_t max_body = 1u << 20, bool allow_same_origin_framing = false)
    {
        www.write("index.html", "<!DOCTYPE html><title>t</title>");
        www.write("app.js", "console.log(1);");

        HttpServer::Options options;
        options.port        = 0;
        options.static_root = www.path;
        options.max_body    = max_body;
        options.allow_same_origin_framing = allow_same_origin_framing;
        server              = std::make_unique<HttpServer>(options);
        server->route("GET", "/api/v1/ping", [](const HttpRequest& req) {
            return HttpResponse::json(200, nlohmann::json{{"pong", true}, {"query", req.query}}.dump());
        });
        server->route("POST", "/api/v1/echo", [](const HttpRequest& req) {
            return HttpResponse{201, req.content_type, req.body, {}};
        });
        server->route("GET", "/api/v1/items/{id}", [](const HttpRequest& req) {
            return HttpResponse::json(200, nlohmann::json{{"id", req.params.at("id")}}.dump());
        });
        server->route("POST", "/api/v1/items/{id}/parts/{part}", [](const HttpRequest& req) {
            return HttpResponse::json(200, nlohmann::json{{"id", req.params.at("id")}, {"part", req.params.at("part")}}.dump());
        });
        server->route("GET", "/api/v1/items/all", [](const HttpRequest&) { return HttpResponse::json(200, R"({"all":true})"); });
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

TEST_CASE("Pages refuse to be framed unless framing is allowed", "[HttpServer]")
{
    RunningServer closed;
    CHECK(fetch(closed.port(), http::verb::get, "/").frame_options == "DENY");
    CHECK(fetch(closed.port(), http::verb::get, "/").csp == "frame-ancestors 'none'");
    CHECK(fetch(closed.port(), http::verb::get, "/api/v1/ping").frame_options == "DENY");
    RunningServer open(1u << 20, true);
    CHECK(fetch(open.port(), http::verb::get, "/").frame_options == "SAMEORIGIN");
    CHECK(fetch(open.port(), http::verb::get, "/").csp == "frame-ancestors 'self'");
    CHECK(fetch(open.port(), http::verb::get, "/api/v1/ping").frame_options == "SAMEORIGIN");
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

TEST_CASE("A {name} segment of a route matches any one segment and is passed decoded", "[HttpServer]")
{
    RunningServer s;
    Reply         reply = fetch(s.port(), http::verb::get, "/api/v1/items/a%20b");
    CHECK(reply.status == 200);
    CHECK(nlohmann::json::parse(reply.body)["id"] == "a b");

    reply = fetch(s.port(), http::verb::post, "/api/v1/items/7/parts/x");
    CHECK(reply.status == 200);
    const auto json = nlohmann::json::parse(reply.body);
    CHECK(json["id"] == "7");
    CHECK(json["part"] == "x");
}

TEST_CASE("A route without parameters wins over one with", "[HttpServer]")
{
    RunningServer s;
    const Reply   reply = fetch(s.port(), http::verb::get, "/api/v1/items/all");
    CHECK(reply.status == 200);
    CHECK(nlohmann::json::parse(reply.body)["all"] == true);
}

TEST_CASE("A parameter does not match an empty segment, nor more than one", "[HttpServer]")
{
    RunningServer s;
    CHECK(fetch(s.port(), http::verb::get, "/api/v1/items/").status == 404);
    CHECK(fetch(s.port(), http::verb::get, "/api/v1/items/1/2").status == 404);
    CHECK(fetch(s.port(), http::verb::get, "/api/v1/items/%zz").status == 404);
}

TEST_CASE("Another method on a route with parameters answers 405", "[HttpServer]")
{
    RunningServer s;
    const Reply   reply = fetch(s.port(), http::verb::delete_, "/api/v1/items/7");
    CHECK(reply.status == 405);
    CHECK(reply.allow == "GET, HEAD");
}

TEST_CASE("Password setup, rotation and opt-out protect HTTP and WebSocket access", "[HttpServer]")
{
    webui_test::TempDir data;
    HttpServer::Options options;
    options.port = 0;
    options.auth_file = data.path / "web-password";
    HttpServer server(options);
    server.route("GET", "/api/v1/private", [](const HttpRequest&) { return HttpResponse::json(200, "{}"); });
    WebSocketHandler echo;
    echo.on_message = [](const auto& client, const std::string& text) { client->send(text); };
    server.websocket("/api/v1/ws", echo);
    std::string error;
    REQUIRE(server.start(error));
    auto auth = [&](const std::string& body, const std::string& cookie = "", const std::string& origin = "") {
        return fetch(server.port(), http::verb::post, "/api/v1/auth", body, cookie, origin);
    };
    auto access = [&](const std::string& cookie = "") {
        return fetch(server.port(), http::verb::get, "/api/v1/private", "", cookie).status;
    };
    CHECK(access() == 401);
    CHECK_THROWS(webui_test::WsClient(server.port(), "/api/v1/ws"));
    CHECK(fetch(server.port(), http::verb::get, "/api/v1/auth").body == R"({"state":"setup"})");
    const std::string setup = R"({"action":"setup","new_password":"first password"})";
    CHECK(auth(setup, "", "https://other.invalid").status == 403);
    CHECK(auth(R"({"action":"setup","new_password":"short"})").status == 400);
    const auto first = auth(setup, "", "https://127.0.0.1");
    REQUIRE(first.status == 200);
    CHECK(first.cookie.find("HttpOnly; SameSite=Strict; Secure") != std::string::npos);
    CHECK(first.cookie.find("Max-Age=2592000") != std::string::npos);
    const auto cookie = first.cookie.substr(0, first.cookie.find(';'));
    CHECK(access("other=1; " + cookie) == 200);
    webui_test::WsClient socket(server.port(), "/api/v1/ws", cookie);
    socket.write("hello");
    REQUIRE(socket.read() == "hello");
    CHECK(auth(setup).status == 409);
    CHECK(auth(R"({"action":"disable","password":"incorrect"})", cookie).status == 401);
    CHECK(auth(R"({"action":"disable","password":"first password"})").status == 401);
    const auto change = auth(R"({"action":"change","password":"first password","new_password":"second password"})", cookie);
    REQUIRE(change.status == 200);
    CHECK(access(cookie) == 401);
    socket.write("revoked");
    CHECK(socket.read().empty());
    CHECK(socket.error());
    const auto updated = change.cookie.substr(0, change.cookie.find(';'));
    CHECK(access(updated) == 200);
    CHECK(auth(R"({"action":"logout"})", updated).status == 200);
    CHECK(access(updated) == 401);
    CHECK(auth(R"({"action":"login","password":"first password"})").status == 401);
    const auto login = auth(R"({"action":"login","password":"second password"})");
    REQUIRE(login.status == 200);
    REQUIRE(auth(R"({"action":"disable","password":"second password"})", login.cookie.substr(0, login.cookie.find(';'))).status == 200);
    CHECK(access() == 200);
    server.stop();

    HttpServer restarted(options);
    REQUIRE(restarted.start(error));
    CHECK(fetch(restarted.port(), http::verb::get, "/api/v1/auth").body == R"({"state":"disabled"})");
    const auto fresh = fetch(restarted.port(), http::verb::post, "/api/v1/auth", setup);
    REQUIRE(fresh.status == 200);
    const auto persistent = fresh.cookie.substr(0, fresh.cookie.find(';'));
    const auto login2 = fetch(restarted.port(), http::verb::post, "/api/v1/auth", R"({"action":"login","password":"first password"})");
    REQUIRE(login2.cookie.find("Max-Age=2592000") != std::string::npos);
    const auto second = login2.cookie.substr(0, login2.cookie.find(';'));
    restarted.stop();
    HttpServer protected_server(options);
    REQUIRE(protected_server.start(error));
    CHECK(fetch(protected_server.port(), http::verb::get, "/api/v1/auth").body == R"({"state":"login"})");
    auto session = [&](HttpServer& instance, const std::string& value) {
        return fetch(instance.port(), http::verb::get, "/api/v1/auth", "", value).body;
    };
    CHECK(session(protected_server, persistent) == R"({"state":"authenticated"})");
    CHECK(session(protected_server, cookie) == R"({"state":"login"})");
    const auto logout = fetch(protected_server.port(), http::verb::post, "/api/v1/auth", R"({"action":"logout"})", persistent);
    CHECK(logout.cookie.find("Max-Age=0") != std::string::npos);
    protected_server.stop();
    HttpServer after_logout(options);
    REQUIRE(after_logout.start(error));
    CHECK(session(after_logout, persistent) == R"({"state":"login"})");
    CHECK(session(after_logout, second) == R"({"state":"authenticated"})");
    after_logout.stop();
    auto entries = nlohmann::json::parse(std::ifstream(data.path / "web-sessions"));
    REQUIRE(entries.size() == 1);
    CHECK(entries.begin().key() != second.substr(second.find('=') + 1));
    entries.begin().value() = 1;
    data.write("web-sessions", entries.dump());
    HttpServer expired(options);
    REQUIRE(expired.start(error));
    CHECK(session(expired, second) == R"({"state":"login"})");
    expired.stop();
    data.write("web-password", "");
    HttpServer corrupt(options);
    CHECK_FALSE(corrupt.start(error));
}
