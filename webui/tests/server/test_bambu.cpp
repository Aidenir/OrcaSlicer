#include "bambu/BambuService.hpp"
#include "events/EventBus.hpp"
#include "http_test_client.hpp"
#include "webui_test_utils.hpp"

#include <catch2/catch_test_macros.hpp>

using namespace Slic3r::Web;
using nlohmann::json;

TEST_CASE("Bambu catalog retains model variants and firmware overrides", "[bambu]")
{
    const auto models = bambu_models(ORCA_TEST_RESOURCES);
    REQUIRE(models.size() >= 15);
    CHECK(models.at("N7").at("00.00.00.00").at("display_name") == "Bambu Lab P2S");
    CHECK(models.contains("O1C"));
    CHECK(models.contains("O1C2"));
    CHECK(models.at("C12").size() > 1);
    CHECK_FALSE(models.contains("filaments_blacklist"));
    for (const auto& model : models.items()) {
        CAPTURE(model.key());
        const auto& base = model.value().at("00.00.00.00");
        CHECK(base.at("model_id") == model.key());
        CHECK(base.at("print").is_object());
    }
    webui_test::TempDir tmp;
    tmp.write("printers/invalid.json", "{");
    tmp.write("printers/unrelated.json", "[]");
    tmp.write("printers/fake.json", R"({"00.00.00.00":{"model_id":"N7","display_name":"wrong","print":{}}})");
    CHECK(bambu_models(tmp.path).empty());
}

TEST_CASE("Bambu status accepts partial reports and ignores invalid or unrelated fields", "[bambu]")
{
    CHECK(bambu_status_patch(json::parse(R"({"print":{"command":"project_file","mc_percent":50}})")).empty());
    const auto patch = bambu_status_patch(json::parse(R"({"print":{"command":"push_status","mc_percent":"101",
        "mc_remaining_time":"12s","print_error":-1,"layer_num":"4","nozzle_temper":214.5,"unknown":"ignored"}})"));
    const json expected = {{"layer_num", 4}, {"nozzle_temper", 214.5}};
    CHECK(patch == expected);
    CHECK(bambu_status_patch(json::parse(R"({"print":{"command":"push_status","mc_remaining_time":18446744073709551615}})")).empty());
}

TEST_CASE("Bambu replay produces a read-only device and incremental events", "[bambu]")
{
    EventBus events;
    BambuService service(events, ORCA_TEST_RESOURCES);
    HttpServer::Options opts;
    opts.port = 0;
    HttpServer server(opts);
    service.add_routes(server);
    server.websocket("/api/v1/events", events.websocket_handler());
    std::string error;
    REQUIRE(server.start(error));
    auto get = [&](const std::string& path) {
        return webui_test::fetch(server.port(), boost::beast::http::verb::get, "/api/v1/bambu/" + path);
    };
    CHECK(json::parse(get("models").body).size() >= 15);
    CHECK(get("models/N7").status == 200);
    CHECK(get("models/unknown").status == 404);
    CHECK(json::parse(get("devices").body).empty());
    webui_test::TempDir tmp;
    tmp.write("invalid.json", R"({"model_id":"N7","reports":[{}]})");
    CHECK_THROWS(service.load_replay(tmp.path / "invalid.json"));
    service.load_replay(BAMBU_TEST_FIXTURE);
    webui_test::WsClient socket(server.port(), "/api/v1/events");
    REQUIRE(json::parse(socket.read()).at("type") == "hello");
    json state = json::object();
    while (true) {
        const auto seq = events.last_seq();
        const bool more = service.advance();
        if (events.last_seq() != seq) {
            const auto event = json::parse(socket.read());
            REQUIRE(event.at("type") == "bambu.status");
            const auto& data = event.at("data");
            CHECK(data.at("simulated") == true);
            CHECK(data.at("revision") == seq + 1);
            for (const auto& field : data.at("patch").items())
                CHECK_FALSE((state.contains(field.key()) && state.at(field.key()) == field.value()));
            state.update(data.at("patch"));
            const auto snapshot = json::parse(get("devices").body).at(0);
            CHECK(snapshot.at("state") == state);
            CHECK(snapshot.at("revision") == data.at("revision"));
            if (seq == 2)
                CHECK(state.at("remaining_seconds") == 240);
        }
        if (!more)
            break;
    }
    CHECK(events.last_seq() == 5);
    CHECK(state.at("gcode_state") == "FINISH");
    CHECK(state.at("percent") == 100);
    CHECK_FALSE(service.advance());
}
