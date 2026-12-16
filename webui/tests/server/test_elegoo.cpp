#include "events/EventBus.hpp"
#include "events/JobRegistry.hpp"
#include "http/HttpServer.hpp"
#include "http_test_client.hpp"
#include "services/ElegooCloud.hpp"
#include "webui_test_utils.hpp"

#include <catch2/catch_test_macros.hpp>
#include <chrono>
#include <filesystem>
#include <nlohmann/json.hpp>
#include <stdexcept>
#include <string>
#include <utility>

namespace {
using namespace Slic3r::Web;
using nlohmann::json;

struct CloudServer {
    EventBus bus;
    JobRegistry jobs{bus};
    HttpServer http;

    CloudServer(const std::filesystem::path& data, ElegooRequest request, ElegooLive live = {}) : http([] {
        HttpServer::Options opts;
        opts.port = 0;
        return opts;
    }())
    {
        register_elegoo_cloud(http, jobs, data, std::move(request), std::move(live));
        std::string error;
        if (!http.start(error))
            throw std::runtime_error(error);
    }

    json run(json input)
    {
        auto reply = webui_test::fetch(http.port(), boost::beast::http::verb::post, "/api/v1/elegoo/cloud", input.dump());
        REQUIRE(reply.status == 202);
        auto id = json::parse(reply.body).at("job").get<std::string>();
        REQUIRE(jobs.wait(id, std::chrono::seconds(3)));
        CHECK(jobs.list().dump().find("secret") == std::string::npos);
        return jobs.get(id)->at("result");
    }
};

const json login{{"action", "login"}, {"accessToken", "secret-A"}, {"refreshToken", "secret-R"}};
const json list{{"action", "list"}};
const json printers{{"code", 0}, {"data", json::array({{{"serialNo", "CC2"}, {"deviceName", "Studio"}, {"private", "secret"}}})}};
}

TEST_CASE("Elegoo account persists, rotates tokens once across restarts and disconnects", "[elegoo]")
{
    webui_test::TempDir dir;
    const auto file = dir.path / "elegoo" / "session.json";
    {
        CloudServer server(dir.path, [](const auto&, const auto&, const auto&) { return printers; });
        CHECK(server.run(list).at("printers").is_null());
        CHECK(server.run(login).at("printers").at(0).at("name") == "Studio");
        CHECK(server.run(login).at("error") == "connected");
#ifndef _WIN32
        namespace fs = std::filesystem;
        CHECK(fs::status(file).permissions() == (fs::perms::owner_read | fs::perms::owner_write));
        CHECK(fs::status(file.parent_path()).permissions() == fs::perms::owner_all);
#endif
    }
    {
        CloudServer server(dir.path, [](const std::string& path, const std::string& token, const json& body) -> json {
            if (path.find("token/refresh") != std::string::npos && body.at("refreshToken") == "secret-R" && body.at("clientId") == "Slicer")
                return {{"code", 0}, {"data", {{"accessToken", "secret-B"}, {"refreshToken", "secret-R2"}}}};
            if (token == "secret-A")
                return {{"code", 30010}};
            if (token != "secret-B")
                throw std::runtime_error("secret");
            if (path.find("serialNo=CC2&pageNo=2&pageSize=20") != std::string::npos)
                return {{"code", 0}, {"data", {{"list", json::array({{{"filename", "clip.gcode"}, {"ignored", "secret"}}})}, {"total", 21}}}};
            return printers;
        });
        CHECK(server.run(list).at("printers").size() == 1);
        CHECK(server.run({{"action", "files"}, {"serial", "other"}, {"page", 1}}).at("error") == "invalid");
        auto files = server.run({{"action", "files"}, {"serial", "CC2"}, {"page", 2}});
        CHECK(files.at("files").at(0) == "clip.gcode");
        CHECK(files.at("more") == false);
    }
    CloudServer server(dir.path, [](const auto&, const auto& token, const auto&) {
        if (token != "secret-B")
            throw std::runtime_error("secret");
        return printers;
    });
    CHECK(server.run(list).at("printers").size() == 1);
    CHECK(server.run({{"action", "disconnect"}}).at("printers").is_null());
    CHECK_FALSE(std::filesystem::exists(file));
    CHECK(server.run(list).at("printers").is_null());
}

TEST_CASE("Elegoo rejects invalid sessions and preserves credentials on temporary failures", "[elegoo]")
{
    webui_test::TempDir dir;
    {
        CloudServer server(dir.path, [](const auto&, const auto&, const auto&) { return printers; });
        CHECK(server.run({{"action", "login"}, {"accessToken", "secret\r\n"}}).at("error") == "invalid");
        CHECK(server.run(login).at("printers").size() == 1);
    }
    {
        CloudServer server(dir.path, [](const auto&, const auto&, const auto&) -> json { throw std::runtime_error("secret"); });
        CHECK(server.run(list).at("error") == "unavailable");
    }
    CloudServer server(dir.path, [](const auto&, const auto&, const auto&) -> json { return {{"code", 401}}; });
    CHECK(server.run(list).at("error") == "expired");
    CHECK(server.run(list).at("printers").is_null());
    CHECK(server.run(login).at("error") == "expired");
    CHECK(server.run(list).at("printers").is_null());
}

TEST_CASE("Elegoo leases one linked printer, keeps credentials out of jobs and invalidates on disconnect", "[elegoo]")
{
    webui_test::TempDir dir;
    ElegooLive live;
    live.submit = [](const json&, const std::string&, ElegooUpload) { return "test"; };
    CloudServer server(dir.path, [](const std::string& path, const auto&, const auto&) -> json {
        if (path.find("agora-token?source=slicer") == std::string::npos) return printers;
        return {{"code", 0}, {"data", {{"devices", printers.at("data")},
            {"agoraToken", {{"rtmToken", "secret-rtm"}, {"userId", 12}, {"rtmUserId", "client"},
                            {"rtcToken", "secret-video"}, {"rtcUserId", 42}}}}}};
    }, live);
    REQUIRE(server.run(login).at("live") == true);
    json link{{"action", "connect"}, {"serial", "CC2"}, {"owner", std::string(32, 'a')}};
    auto get = [&](std::string owner, unsigned status) {
        const json body{{"action", "credentials"}, {"serial", "CC2"}, {"owner", owner}};
        auto response = webui_test::fetch(server.http.port(), boost::beast::http::verb::post,
                                          "/api/v1/elegoo/live", body.dump());
        REQUIRE(response.status == status);
        return json::parse(response.body);
    };
    REQUIRE(server.run(link).at("ready") == true);
    CHECK(server.run(link).at("error") == "in_use");
    get(std::string(32, 'b'), 409);
    CHECK(get(link.at("owner"), 200).at("token") == "secret-rtm");
    get(link.at("owner"), 409);
    link["action"] = "renew";
    CHECK(server.run(link).at("ready") == true);
    CHECK(get(link.at("owner"), 200).at("video") == "secret-video");
    server.run({{"action", "disconnect"}});
    get(link.at("owner"), 409);
}
