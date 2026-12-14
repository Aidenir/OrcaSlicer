#include "events/EventBus.hpp"
#include "events/JobRegistry.hpp"
#include "http/HttpServer.hpp"
#include "http_test_client.hpp"

#include <catch2/catch_test_macros.hpp>
#include <nlohmann/json.hpp>

#include <atomic>
#include <chrono>
#include <memory>
#include <stdexcept>
#include <string>
#include <thread>
#include <vector>

using namespace Slic3r::Web;
using webui_test::WsClient;
namespace http = boost::beast::http;
using namespace std::chrono_literals;

namespace {

// A server with the event bus at /api/v1/events and the job routes.
struct EventServer
{
    EventBus                    bus;
    JobRegistry                 jobs;
    std::unique_ptr<HttpServer> server;

    explicit EventServer(std::size_t history = 512, std::size_t keep_finished = 64) : bus(history), jobs(bus, keep_finished)
    {
        HttpServer::Options options;
        options.port = 0;
        server       = std::make_unique<HttpServer>(options);
        server->websocket("/api/v1/events", bus.websocket_handler());
        jobs.add_routes(*server);
        std::string error;
        if (!server->start(error))
            throw std::runtime_error(error);
    }
    // The server goes first: its connections hold the bus's handler.
    ~EventServer() { server->stop(); }

    uint16_t port() const { return server->port(); }
};

nlohmann::json next(WsClient& client)
{
    const std::string text = client.read();
    return text.empty() ? nlohmann::json() : nlohmann::json::parse(text);
}

// The events of one job until it finishes.
std::vector<nlohmann::json> until_finished(WsClient& client)
{
    std::vector<nlohmann::json> events;
    for (;;) {
        nlohmann::json event = next(client);
        if (event.is_null())
            break;
        events.push_back(event);
        if (event["type"] == "job.finished")
            break;
    }
    return events;
}

} // namespace

TEST_CASE("A client is greeted with the latest event number, then gets each new event", "[EventBus]")
{
    EventServer s;
    s.bus.publish("a", {{"x", 1}});
    WsClient client(s.port(), "/api/v1/events");
    const nlohmann::json hello = next(client);
    CHECK(hello["type"] == "hello");
    CHECK(hello["seq"] == 1);
    CHECK(hello["data"]["resync"] == false);

    CHECK(s.bus.publish("b", {{"y", 2}}) == 2);
    const nlohmann::json event = next(client);
    CHECK(event["seq"] == 2);
    CHECK(event["type"] == "b");
    CHECK(event["data"]["y"] == 2);
}

TEST_CASE("A client that reconnects gets the events it missed, then the greeting", "[EventBus]")
{
    EventServer s;
    for (int i = 0; i < 3; ++i)
        s.bus.publish("e", {{"i", i}});
    WsClient client(s.port(), "/api/v1/events?since=1");
    CHECK(next(client)["seq"] == 2);
    CHECK(next(client)["seq"] == 3);
    const nlohmann::json hello = next(client);
    CHECK(hello["type"] == "hello");
    CHECK(hello["data"]["resync"] == false);
}

TEST_CASE("A client that missed more than the bus keeps is told to fetch the state again", "[EventBus]")
{
    EventServer s(2);
    for (int i = 0; i < 5; ++i)
        s.bus.publish("e", {});
    SECTION("an old number")
    {
        WsClient             client(s.port(), "/api/v1/events?since=1");
        const nlohmann::json hello = next(client);
        CHECK(hello["type"] == "hello");
        CHECK(hello["seq"] == 5);
        CHECK(hello["data"]["resync"] == true);
    }
    SECTION("a number from an earlier run of the server")
    {
        WsClient client(s.port(), "/api/v1/events?since=99");
        CHECK(next(client)["data"]["resync"] == true);
    }
}

TEST_CASE("A job reports its start, progress and result", "[JobRegistry]")
{
    EventServer s;
    WsClient    client(s.port(), "/api/v1/events");
    REQUIRE(next(client)["type"] == "hello");

    const std::string id = s.jobs.start("test", {{"plate", 1}}, [](JobContext& job) {
        job.progress(50, "half");
        job.warning({{"message", "careful"}});
        return nlohmann::json{{"answer", 42}};
    });
    const auto events = until_finished(client);
    REQUIRE(events.size() == 4);
    CHECK(events[0]["type"] == "job.started");
    CHECK(events[0]["data"]["id"] == id);
    CHECK(events[0]["data"]["info"]["plate"] == 1);
    CHECK(events[1]["type"] == "job.progress");
    CHECK(events[1]["data"]["percent"] == 50);
    CHECK(events[1]["data"]["message"] == "half");
    CHECK(events[2]["type"] == "job.warning");
    CHECK(events[3]["data"]["state"] == "done");
    CHECK(events[3]["data"]["result"]["answer"] == 42);
    CHECK(events[3]["data"]["percent"] == 100);
}

TEST_CASE("A cancelled job ends as cancelled, and its cancel hook runs", "[JobRegistry]")
{
    EventServer       s;
    std::atomic<bool> hook_ran{false};
    const std::string id = s.jobs.start("test", {}, [&](JobContext& job) {
        job.on_cancel([&] { hook_ran = true; });
        while (!job.cancelled())
            std::this_thread::sleep_for(1ms);
        job.throw_if_cancelled();
        return nlohmann::json();
    });
    CHECK(s.jobs.cancel(id));
    REQUIRE(s.jobs.wait(id, 5000ms));
    CHECK(s.jobs.get(id).value()["state"] == "cancelled");
    CHECK(hook_ran);
    CHECK_FALSE(s.jobs.cancel(id));
}

TEST_CASE("A job whose work throws ends as failed with the message", "[JobRegistry]")
{
    EventServer       s;
    const std::string id = s.jobs.start("test", {}, [](JobContext&) -> nlohmann::json { throw std::runtime_error("no luck"); });
    REQUIRE(s.jobs.wait(id, 5000ms));
    const nlohmann::json job = s.jobs.get(id).value();
    CHECK(job["state"] == "failed");
    CHECK(job["error"] == "no luck");
}

TEST_CASE("Only the latest finished jobs are kept", "[JobRegistry]")
{
    EventServer s(512, 2);
    for (int i = 0; i < 4; ++i)
        REQUIRE(s.jobs.wait(s.jobs.start("test", {}, [](JobContext&) { return nlohmann::json(); }), 5000ms));
    // The last job's thread may still be dropping the older ones.
    for (int i = 0; i < 100 && s.jobs.list().size() > 2; ++i)
        std::this_thread::sleep_for(10ms);
    const nlohmann::json jobs = s.jobs.list();
    REQUIRE(jobs.size() == 2);
    CHECK(jobs[0]["id"] == "3");
    CHECK(jobs[1]["id"] == "4");
}

TEST_CASE("Jobs are listed, read and cancelled over HTTP", "[JobRegistry]")
{
    EventServer       s;
    std::atomic<bool> release{false};
    const std::string id = s.jobs.start("slice", {{"plate", 2}}, [&](JobContext& job) {
        while (!job.cancelled() && !release)
            std::this_thread::sleep_for(1ms);
        return nlohmann::json();
    });

    auto reply = webui_test::fetch(s.port(), http::verb::get, "/api/v1/jobs");
    CHECK(reply.status == 200);
    CHECK(nlohmann::json::parse(reply.body)["jobs"][0]["kind"] == "slice");

    reply = webui_test::fetch(s.port(), http::verb::get, "/api/v1/jobs/" + id);
    CHECK(reply.status == 200);
    CHECK(nlohmann::json::parse(reply.body)["state"] == "running");

    CHECK(webui_test::fetch(s.port(), http::verb::get, "/api/v1/jobs/nope").status == 404);
    CHECK(webui_test::fetch(s.port(), http::verb::post, "/api/v1/jobs/nope/cancel").status == 404);

    reply = webui_test::fetch(s.port(), http::verb::post, "/api/v1/jobs/" + id + "/cancel");
    CHECK(reply.status == 202);
    REQUIRE(s.jobs.wait(id, 5000ms));
    CHECK(webui_test::fetch(s.port(), http::verb::post, "/api/v1/jobs/" + id + "/cancel").status == 409);
}

TEST_CASE("Destroying the registry cancels the running jobs and waits for them", "[JobRegistry]")
{
    EventBus          bus;
    std::atomic<bool> ended{false};
    {
        JobRegistry jobs(bus);
        jobs.start("test", {}, [&](JobContext& job) {
            while (!job.cancelled())
                std::this_thread::sleep_for(1ms);
            ended = true;
            return nlohmann::json();
        });
    }
    CHECK(ended);
}
