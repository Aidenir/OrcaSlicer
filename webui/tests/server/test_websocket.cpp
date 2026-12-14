#include "http/HttpServer.hpp"
#include "http_test_client.hpp"

#include <boost/beast/websocket/error.hpp>
#include <boost/beast/websocket/rfc6455.hpp>
#include <catch2/catch_test_macros.hpp>

#include <atomic>
#include <chrono>
#include <cstdint>
#include <memory>
#include <mutex>
#include <stdexcept>
#include <string>
#include <thread>

using namespace Slic3r::Web;
using webui_test::WsClient;
namespace http = boost::beast::http;
namespace ws   = boost::beast::websocket;

namespace {

// A server with an echo WebSocket at /api/v1/ws that greets each connection with its query.
struct EchoServer
{
    std::mutex                           mutex;
    std::weak_ptr<WebSocketConnection>   last; // weak: a connection must not outlive the server
    std::atomic<int>                     closed{0};
    std::unique_ptr<HttpServer>          server;

    explicit EchoServer(std::size_t max_queued = 1024)
    {
        HttpServer::Options options;
        options.port       = 0;
        options.max_queued = max_queued;
        server             = std::make_unique<HttpServer>(options);
        WebSocketHandler handler;
        handler.on_open = [this](const std::shared_ptr<WebSocketConnection>& c) {
            {
                std::lock_guard<std::mutex> lock(mutex);
                last = c;
            }
            c->send("hello " + c->query());
        };
        handler.on_message = [](const std::shared_ptr<WebSocketConnection>& c, const std::string& text) { c->send("echo " + text); };
        handler.on_close   = [this](const std::shared_ptr<WebSocketConnection>&) { ++closed; };
        server->websocket("/api/v1/ws", handler);
        std::string error;
        if (!server->start(error))
            throw std::runtime_error(error);
    }

    std::shared_ptr<WebSocketConnection> connection()
    {
        std::lock_guard<std::mutex> lock(mutex);
        return last.lock();
    }
};

} // namespace

TEST_CASE("A WebSocket endpoint opens with the request's query and echoes", "[WebSocket]")
{
    EchoServer server;
    WsClient   client(server.server->port(), "/api/v1/ws?since=4");
    CHECK(client.read() == "hello since=4");
    client.write("abc");
    CHECK(client.read() == "echo abc");
}

TEST_CASE("A connection sends what another thread gives it", "[WebSocket]")
{
    EchoServer server;
    WsClient   client(server.server->port(), "/api/v1/ws");
    REQUIRE(client.read() == "hello ");
    std::thread([&] { server.connection()->send("from elsewhere"); }).join();
    CHECK(client.read() == "from elsewhere");
}

TEST_CASE("The server learns when a client goes", "[WebSocket]")
{
    EchoServer server;
    {
        WsClient client(server.server->port(), "/api/v1/ws");
        REQUIRE(client.read() == "hello ");
    }
    for (int i = 0; i < 100 && server.closed == 0; ++i)
        std::this_thread::sleep_for(std::chrono::milliseconds(20));
    CHECK(server.closed == 1);
}

TEST_CASE("A plain request to a WebSocket endpoint answers 426", "[WebSocket]")
{
    EchoServer server;
    const auto reply = webui_test::fetch(server.server->port(), http::verb::get, "/api/v1/ws");
    CHECK(reply.status == 426);
}

TEST_CASE("A WebSocket handshake on another path is refused", "[WebSocket]")
{
    EchoServer server;
    CHECK_THROWS(WsClient(server.server->port(), "/api/v1/other"));
}

TEST_CASE("A client that falls too far behind is disconnected", "[WebSocket]")
{
    EchoServer server(4);
    WsClient   client(server.server->port(), "/api/v1/ws");
    REQUIRE(client.read() == "hello ");
    // More than the socket buffers hold, sent without the client reading.
    const std::string big(1u << 20, 'x');
    const auto        connection = server.connection();
    for (int i = 0; i < 64; ++i)
        connection->send(big);
    int received = 0;
    while (!client.read().empty())
        ++received;
    CHECK(received < 64);
    CHECK(client.error() == ws::error::closed);
}
