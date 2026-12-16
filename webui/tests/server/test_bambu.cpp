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

TEST_CASE("AMS reports preserve slot numbers and replace removed spools", "[bambu]")
{
    const auto patch = bambu_status_patch(json::parse(R"({"print":{"command":"push_status","ams":{"ams":[
        {"id":"1","tray":[{"id":"0"},{"id":1,"tray_type":"PLA","tray_color":"123456ff","remain":"58"},
        {"id":2,"tray_type":"ABS","tray_color":"invalid","remain":-1},{"id":4,"tray_type":"PLA"}]}
    ]}}})"));
    const auto expected = json::parse(R"([{"slot":5,"type":"PLA","color":"#123456","remaining":58},{"slot":6,"type":"ABS"}])");
    CHECK(patch.at("slots") == expected);
    CHECK(bambu_status_patch(json::parse(R"({"print":{"command":"push_status","ams":{"ams":[]}}})")).at("slots").empty());
    CHECK_FALSE(bambu_status_patch(json::parse(R"({"print":{"command":"push_status","ams":{"tray_now":"2"}}})")).contains("slots"));
}

TEST_CASE("AMS rehearsal validates profile, spools and sparse filament indices", "[bambu]")
{
    EventBus events;
    BambuService service(events, ORCA_TEST_RESOURCES);
    const auto plan = json::parse(R"({"model_id":"N7","items":[{"plate":0,"materials":[{"filament":2,"type":"PLA"}]}]})");
    const auto fixture = json::parse(std::ifstream(BAMBU_TEST_FIXTURE));
    json body = {{"device", "replay"}, {"slots", bambu_status_patch(fixture["reports"][0]).at("slots")}, {"mapping", {{"2", 1}}}};
    CHECK_THROWS(service.check_mapping(plan, body));
    service.load_replay(BAMBU_TEST_FIXTURE);
    REQUIRE(service.advance());
    CHECK(service.check_mapping(plan, body).at("plates")[0].at("auto_flow_cali") == 0);
    for (const auto& invalid : {"null", R"({"flow_calibration":"yes"})", R"({"bed_leveling":2})",
                                R"({"timelapse":1})", R"({"other":true})"}) {
        body["options"] = json::parse(invalid);
        CHECK_THROWS(service.check_mapping(plan, body));
    }
    body["options"] = {{"bed_leveling", "on"}, {"flow_calibration", "auto"}, {"timelapse", true}};
    const auto result = service.check_mapping(plan, body);
    auto wrong_nozzle = plan;
    wrong_nozzle["items"][0]["nozzle_diameters"] = json::array({0.6});
    CHECK_THROWS_AS(service.check_mapping(wrong_nozzle, body), std::invalid_argument);
    const auto& params = result.at("plates")[0];
    CHECK(params.at("auto_bed_leveling") == 1);
    CHECK(params.at("task_bed_leveling") == true);
    CHECK(params.at("auto_flow_cali") == 2);
    CHECK(params.at("task_flow_cali") == false);
    CHECK(params.at("task_record_timelapse") == true);
    CHECK(result.at("simulated") == true);
    CHECK(result.at("plates")[0].at("ams_mapping") == json::parse("[-1,-1,1]"));
    auto changed = plan;
    changed["model_id"] = "N1";
    CHECK_THROWS(service.check_mapping(changed, body));
    changed = plan;
    changed["items"][0]["materials"].push_back({{"filament", 0}, {"type", "PLA"}});
    body["mapping"]["0"] = 1;
    CHECK_THROWS(service.check_mapping(changed, body));
    for (int slot : {-1, 2, 3, 99}) {
        body["mapping"]["2"] = slot;
        CHECK_THROWS(service.check_mapping(plan, body));
    }
    body["mapping"]["2"] = 0;
    body["slots"][0]["remaining"] = 0;
    CHECK_THROWS(service.check_mapping(plan, body));
}

TEST_CASE("Rehearsal rejects calibration modes missing from the printer baseline", "[bambu]")
{
    EventBus events;
    BambuService service(events, ORCA_TEST_RESOURCES);
    auto fixture = json::parse(std::ifstream(BAMBU_TEST_FIXTURE));
    fixture["model_id"] = "C11";
    webui_test::TempDir tmp;
    tmp.write("printer.json", fixture.dump());
    service.load_replay(tmp.path / "printer.json");
    REQUIRE(service.advance());
    const auto plan = json::parse(R"({"model_id":"C11","items":[{"plate":1,"materials":[{"filament":0,"type":"PLA"}]}]})");
    json body = {{"device", "replay"}, {"slots", bambu_status_patch(fixture["reports"][0]).at("slots")}, {"mapping", {{"0", 0}}}};
    CHECK(service.check_mapping(plan, body).at("plates")[0].at("plate_index") == 2);
    body["options"] = {{"flow_calibration", "on"}};
    CHECK_THROWS_AS(service.check_mapping(plan, body), std::invalid_argument);
}

TEST_CASE("Replay actions are revision checked and clear stale fields on restart", "[bambu]")
{
    EventBus events;
    BambuService service(events, ORCA_TEST_RESOURCES);
    CHECK_THROWS(service.control_replay("restart", 0));
    service.load_replay(BAMBU_TEST_FIXTURE);
    REQUIRE(service.advance());
    REQUIRE(service.advance());
    CHECK_THROWS(service.control_replay("pause", 1));
    service.control_replay("pause", 2);
    CHECK(service.advance());
    CHECK(events.last_seq() == 3);
    service.control_replay("resume", 3);
    REQUIRE(service.advance());
    service.control_replay("stop", 5);
    CHECK_FALSE(service.advance());
    CHECK_THROWS(service.control_replay("resume", 6));
    service.control_replay("restart", 6);
    CHECK(service.advance());
    CHECK(events.last_seq() == 8);
}

TEST_CASE("HMS ignores reserved bytes and invalid entries and clears on explicit empty lists", "[bambu]")
{
    auto report = json::parse(R"({"print":{"command":"push_status","nozzle_diameter":"0.4","hms":[
        {"attr":83886859,"code":65540},{"attr":-1,"code":2},{"attr":1,"code":999999},{}]}})");
    auto patch = bambu_status_patch(report);
    CHECK(patch.at("nozzle_diameter") == 0.4);
    CHECK(patch.at("hms") == json::parse(R"([{"code":"0500030000010004","level":1}])"));
    report["print"]["hms"] = json::array();
    report["print"]["nozzle_diameter"] = "invalid";
    patch = bambu_status_patch(report);
    CHECK(patch.at("hms").empty());
    CHECK_FALSE(patch.contains("nozzle_diameter"));
}

TEST_CASE("Synthetic P1P failure resolves a bundled HMS message", "[bambu]")
{
    EventBus events;
    BambuService service(events, ORCA_TEST_RESOURCES);
    service.load_replay(std::filesystem::path(BAMBU_TEST_FIXTURE).parent_path() / "p1p.json");
    REQUIRE(service.advance());
    CHECK_FALSE(service.advance());
    HttpServer::Options opts;
    opts.port = 0;
    HttpServer server(opts);
    service.add_routes(server);
    std::string error;
    REQUIRE(server.start(error));
    auto res = webui_test::fetch(server.port(), boost::beast::http::verb::get, "/api/v1/bambu/devices");
    const auto device = json::parse(res.body).at(0);
    CHECK(device.at("state").at("hms")[0].at("message").get<std::string>().find("Filament Buffer") != std::string::npos);
    CHECK(device.at("state").at("nozzle_diameter") == 0.6);
}

TEST_CASE("LAN preflight checks the latest spool and nozzle without issuing commands", "[bambu]")
{
    EventBus events;
    BambuService service(events, ORCA_TEST_RESOURCES);
    service.configure_lan("N7", "Studio", "093");
    auto plan = json::parse(R"({"model_id":"N7","items":[{"plate":0,"nozzle_diameters":[0.4],"materials":[{"filament":0,"type":"PLA"}]}]})");
    const auto report = json::parse(std::ifstream(BAMBU_TEST_FIXTURE)).at("reports")[0];
    json body = {{"device", "lan"}, {"slots", bambu_status_patch(report).at("slots")}, {"mapping", {{"0", 0}}}};
    CHECK_THROWS_AS(service.check_mapping(plan, body), std::invalid_argument);
    REQUIRE(service.receive_report(report));
    const auto seq = events.last_seq();
    const auto result = service.check_mapping(plan, body);
    CHECK(result.at("simulated") == false);
    CHECK(result.at("plates")[0].at("ams_mapping") == json::array({0}));
    CHECK(events.last_seq() == seq);
    REQUIRE(service.receive_report(json::parse(R"({"print":{"command":"push_status","nozzle_diameter":"0.6"}})")));
    CHECK_THROWS_AS(service.check_mapping(plan, body), std::invalid_argument);
    REQUIRE(service.receive_report(report));
    REQUIRE(service.receive_report(json::parse(R"({"print":{"command":"push_status","ams":{"ams":[]}}})")));
    CHECK_THROWS_AS(service.check_mapping(plan, body), std::invalid_argument);
    service.connection("offline");
    CHECK_THROWS_AS(service.check_mapping(plan, body), std::invalid_argument);
}

TEST_CASE("AMS maps a detected PLA tray at zero percent but rejects PETG and removed trays", "[bambu]")
{
    EventBus events;
    BambuService service(events, ORCA_TEST_RESOURCES);
    service.configure_lan("N7", "P2S", "");
    auto report = json::parse(R"({"print":{"command":"push_status","ams":{"tray_exist_bits":"9","ams":[
        {"id":"0","tray":[{"id":"0","tray_type":"PETG"},{"id":"1","tray_type":"PLA","remain":80},
        {"id":"3","tray_type":"PLA","tray_color":"FFFFFFFF","remain":0}]}
    ]}}})");
    REQUIRE(service.receive_report(report));
    const auto plan = json::parse(R"({"model_id":"N7","items":[{"plate":0,"materials":[{"filament":0,"type":"PLA"}]}]})");
    const auto slots = service.snapshot().at("state").at("slots");
    REQUIRE(slots.size() == 2);
    CHECK(slots[1].at("remaining") == 0);
    json body = {{"device", "lan"}, {"slots", slots}, {"mapping", {{"0", 3}}}};
    CHECK(service.check_mapping(plan, body).at("plates")[0].at("ams_mapping") == json::array({3}));
    body["mapping"]["0"] = 0;
    CHECK_THROWS(service.check_mapping(plan, body));
    body["mapping"]["0"] = 3;
    report["print"]["ams"] = {{"tray_exist_bits", "1"}};
    REQUIRE(service.receive_report(report));
    CHECK_THROWS(service.check_mapping(plan, body));
    body["slots"] = service.snapshot().at("state").at("slots");
    CHECK(body["slots"].size() == 1);
    CHECK_THROWS(service.check_mapping(plan, body));
    report["print"]["ams"]["tray_exist_bits"] = "9";
    REQUIRE(service.receive_report(report));
    CHECK(service.snapshot().at("state").at("slots").size() == 1);
}

TEST_CASE("Bambu settings decode packed fields and retain the independent AMS tray inventory", "[bambu]")
{
    const auto patch = bambu_status_patch(json::parse(R"({"print":{"command":"push_status","cfg":"69000",
        "spd_lvl":"3","xcam":{"cfg":384},"ams":{"tray_now":"3","insert_flag":true,
        "ams":[{"id":"0","humidity_raw":"34","temp":"27.5","sn":"private"}]}}})"));
    CHECK(patch.at("active_tray") == 3);
    CHECK(patch.at("ams_units") == json::parse(R"([{"id":0,"humidity_raw":34,"temp":27.5}])"));
    CHECK(patch.at("insert_flag") == true);
    CHECK(patch.at("auto_refill") == true);
    CHECK(patch.at("calibrate_remain_flag") == true);
    CHECK(patch.at("speed_mode") == 2);
    CHECK(patch.at("spaghetti_detector") == true);
    CHECK(patch.at("spaghetti_detector_level") == "medium");
    CHECK(patch.at("first_layer_inspector") == true);
    const auto legacy = bambu_status_patch(json::parse(R"({"print":{"command":"push_status","home_flag":1024,
        "xcam":{"printing_monitor":false,"halt_print_sensitivity":"low"}}})"));
    CHECK(legacy.at("auto_refill") == true);
    CHECK(legacy.at("printing_monitor") == false);
    CHECK(legacy.at("printing_monitor_level") == "low");
}

TEST_CASE("Calibration history accepts decimal strings and drops invalid values and identifiers", "[bambu]")
{
    const auto patch = bambu_status_patch(json::parse(R"({"print":{"command":"extrusion_cali_get","filaments":[
        {"name":"PLA","k_value":"0.025","nozzle_diameter":"0.4","nozzle_sn":"private"},
        {"k_value":-1},{"k_value":"nan"},{"k_value":11}]}})"));
    CHECK(patch.at("calibrations") == json::parse(R"([{"name":"PLA","k":0.025,"diameter":0.4}])"));
}

TEST_CASE("Active extruder and tray use the current route rather than the next one", "[bambu]")
{
    const auto patch = bambu_status_patch(json::parse(R"({"print":{"command":"push_status","device":{
        "extruder":{"state":18,"info":[{"id":0,"temp":29},{"id":1,"temp":210,"snow":258,"star":0}]}}}})"));
    CHECK(patch.at("active_extruder") == 1);
    CHECK(patch.at("nozzle_temper") == 210);
    CHECK(patch.at("active_tray") == 6);
    CHECK(patch.at("active_tool_hot") == true);
    const auto switching = bambu_status_patch(json::parse(R"({"print":{"command":"push_status","device":{
        "extruder":{"state":242,"info":[{"id":0,"temp":210}]}}}})"));
    CHECK(switching.at("active_extruder") == -1);
    CHECK(switching.at("active_tool_hot") == false);
}
