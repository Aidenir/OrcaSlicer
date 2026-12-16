#include "project_test_utils.hpp"
#include "project/CustomGCodes.hpp"
#include "project/ProjectOps.hpp"
#include "slicing/CentauriGcode.hpp"
#include "slicing/SliceService.hpp"

#include <catch2/catch_approx.hpp>
#include <catch2/catch_test_macros.hpp>
#include <boost/nowide/fstream.hpp>
#include <nlohmann/json.hpp>

#include <chrono>
#include <cstdint>
#include <string>

using namespace Slic3r;
using namespace project_test;
using nlohmann::json;
using Catch::Approx;

TEST_CASE("A plate's objects are sliced into G-code and toolpaths", "[SliceService]")
{
    Server            server;
    Web::SliceService slicing(server.projects, server.presets, server.jobs);
    const std::string id = server.import("20mm_cube.obj");

    std::string error;
    const auto  job = slicing.start(id, 0, error);
    INFO(error);
    REQUIRE(job);
    REQUIRE(server.jobs.wait(*job, std::chrono::minutes(5)));
    const json done = *server.jobs.get(*job);
    INFO(done.dump());
    REQUIRE(done["state"] == "done");
    CHECK(done["result"]["print_time"].get<double>() > 0.);
    CHECK(done["result"]["filament_used_mm"].get<double>() > 0.);
    // The sliced info: the time of each mode, normal first, the number of layers (a 20 mm cube at the
    // process's 0.2 mm), and nothing the G-code processor warns of.
    REQUIRE(done["result"]["time_modes"].size() == 2);
    CHECK(done["result"]["time_modes"][0]["time"] == done["result"]["print_time"]);
    CHECK(done["result"]["layers"].get<int>() == Approx(100).margin(2));
    CHECK(done["result"]["gcode_warnings"].empty());
    CHECK(done["result"]["printable"] == true);

    // What the legend shows beside the toolpaths: the filament of each line type, in metres and grams,
    // adding up to the total, and the one filament's use by the model.
    const json& legend = done["result"]["legend"];
    double used_m = 0., used_g = 0.;
    for (const json& role : legend["roles"]) {
        CHECK(role["role"].get<unsigned>() < 20);
        used_m += role["used_m"].get<double>();
        used_g += role["used_g"].get<double>();
    }
    CHECK(used_m * 1000. == Approx(done["result"]["filament_used_mm"].get<double>()).epsilon(0.01));
    CHECK(used_g == Approx(done["result"]["filament_weight_g"].get<double>()).epsilon(0.01));
    CHECK(legend["travel_moves"].get<unsigned>() > 0);
    CHECK(legend["prepare_time"].get<double>() >= 0.);
    CHECK(legend["filament_changes"] == 0);
    REQUIRE(legend["filaments"].size() == 1);
    CHECK(legend["filaments"][0]["filament"] == 0);
    CHECK(legend["filaments"][0]["model"][0].get<double>() * 1000. ==
          Approx(done["result"]["filament_used_mm"].get<double>()).epsilon(0.01));
    CHECK(legend["filaments"][0]["support"].is_null());

    const json result = slicing.result(id, 0);
    CHECK(result["state"] == "done");
    CHECK(result["stale"] == false);
    CHECK(result["gcode_size"].get<uint64_t>() > 1000);

    // The G-code window's lines: numbered from 1, without line endings, capped at max_gcode_lines.
    const auto lines = slicing.gcode_lines(id, 0, 1, 3);
    REQUIRE(lines);
    const uint64_t total = (*lines)["total"].get<uint64_t>();
    CHECK(total > 100);
    CHECK(result["gcode_lines"] == total);
    CHECK((*lines)["from"] == 1);
    REQUIRE((*lines)["lines"].size() == 3);
    for (const json& line : (*lines)["lines"])
        CHECK(line.get<std::string>().find_first_of("\r\n") == std::string::npos);
    CHECK((*lines)["lines"][0].get<std::string>().rfind("; HEADER_BLOCK_START", 0) == 0);
    CHECK((*slicing.gcode_lines(id, 0, 1, 5000))["lines"].size() == Web::SliceService::max_gcode_lines);
    const auto last = slicing.gcode_lines(id, 0, total - 1, 10);
    CHECK((*last)["lines"].size() == 2);
    CHECK((*slicing.gcode_lines(id, 0, total + 1, 10))["lines"].empty());
    CHECK_FALSE(slicing.gcode_lines(id, 1, 1, 10));

    const auto token = result.at("slice_id").get<std::string>();
    CHECK_THROWS(slicing.export_archive(id, 0, "replaced"));
    for (int attempt = 0; attempt < 2; ++attempt) {
        const auto archive = slicing.export_archive(id, 0, token);
        REQUIRE(server.jobs.wait(archive, std::chrono::minutes(1)));
        const auto exported = *server.jobs.get(archive);
        INFO(exported.dump());
        REQUIRE(exported.at("state") == "done");
        CHECK(exported.at("result").at("name") == result.at("gcode_name").get<std::string>() + ".3mf");
    }

    // Changing the project makes the slice stale.
    REQUIRE(server.projects.import_file(id, "pyramid.obj", test_model("pyramid.obj"), error));
    CHECK(slicing.result(id, 0)["stale"] == true);
    CHECK_THROWS(slicing.export_archive(id, 0, token));
}

TEST_CASE("The Centauri Carbon 2 keeps the chosen print speed through filament changes", "[SliceService]")
{
    const std::string sliced = "; CP TOOLCHANGE START\n; toolchange #1\n; WIPE_TOWER_START\nM220 S100\nG1 X1\n"
                               "M220 S100\nM220 S100 ; my own\n; CP TOOLCHANGE START\nM220 S100\n"
                               "; CP PRIMING START\n;--------------------\nM106 S255\nM220 S100\n";
    const std::string kept   = "; CP TOOLCHANGE START\n; toolchange #1\n; WIPE_TOWER_START\n;220 S100\nG1 X1\n"
                               "M220 S100\nM220 S100 ; my own\n; CP TOOLCHANGE START\n;220 S100\n"
                               "; CP PRIMING START\n;--------------------\nM106 S255\n;220 S100\n";
    DataDir           dir;
    const std::string path      = (dir.path / "cc2.gcode").string();
    auto rewritten = [&](const std::string& model) {
        boost::nowide::ofstream(path, std::ios::binary) << sliced;
        DynamicPrintConfig config;
        config.set_key_value("printer_model", new ConfigOptionString(model));
        Web::keep_print_speed(config, path);
        return read_file(path);
    };

    CHECK(rewritten("Elegoo Centauri Carbon 2") == kept);
    CHECK(rewritten("Elegoo Centauri Carbon") == sliced);
}

TEST_CASE("Slicing an empty plate fails with the reason", "[SliceService]")
{
    Server            server;
    Web::SliceService slicing(server.projects, server.presets, server.jobs);
    const std::string id = server.projects.create("");

    std::string error;
    const auto  job = slicing.start(id, 0, error);
    REQUIRE(job);
    REQUIRE(server.jobs.wait(*job, std::chrono::minutes(1)));
    const json failed = *server.jobs.get(*job);
    CHECK(failed["state"] == "failed");
    CHECK(failed["error"] == "Plate 1 is empty.");
    CHECK(slicing.result(id, 0)["state"] == "none");
}

TEST_CASE("A slice can be cancelled", "[SliceService]")
{
    Server            server;
    Web::SliceService slicing(server.projects, server.presets, server.jobs);
    const std::string id = server.import("20mm_cube.obj");

    std::string error;
    const auto  job = slicing.start(id, 0, error);
    REQUIRE(job);
    server.jobs.cancel(*job);
    REQUIRE(server.jobs.wait(*job, std::chrono::minutes(5)));
    // It may have finished before the cancel reached it.
    const std::string state = server.jobs.get(*job)->at("state").get<std::string>();
    CHECK((state == "cancelled" || state == "done"));
}

TEST_CASE("Layer codes go into the plate's G-code, and changing them makes only that slice stale", "[SliceService]")
{
    Server            server;
    Web::SliceService slicing(server.projects, server.presets, server.jobs);
    std::string       error;
    // Two filaments, as a filament change needs; the cube prints with the first.
    REQUIRE(server.presets.set_filament_count(2, "#FF0000", error));
    // The prime tower would need placing on the plate, which the web UI does not do yet.
    REQUIRE(server.presets.edit_config("print", json::array({{{"key", "enable_prime_tower"}, {"value", "0"}}}), error));
    const std::string id = server.import("20mm_cube.obj");

    auto slice = [&] {
        const auto job = slicing.start(id, 0, error);
        INFO(error);
        REQUIRE(job);
        REQUIRE(server.jobs.wait(*job, std::chrono::minutes(5)));
        const json done = *server.jobs.get(*job);
        INFO(done.dump());
        REQUIRE(done["state"] == "done");
        return done["result"];
    };
    const json plain = slice();
    CHECK(plain["legend"]["filaments"].size() == 1);
    CHECK(plain["layer_codes"]["pause_gcode"] == "PAUSE");
    CHECK(plain["layer_codes"]["by_object"] == false);

    // As the layer slider's menus add them: a pause at 5 mm, custom G-code at 10 mm and a change to
    // the second filament at 15 mm.
    std::string     parse_error;
    const auto info = Web::parse_custom_gcodes(json::parse(R"({"mode": "MultiAsSingle", "gcodes": [
        {"print_z": 15.0, "type": "ToolChange", "extruder": 2, "color": "#FF0000"},
        {"print_z": 5.0, "type": "PausePrint", "extruder": 1},
        {"print_z": 10.0, "type": "Custom", "extruder": 1, "extra": "M117 Hello from the web"}]})"),
                                               parse_error);
    INFO(parse_error);
    REQUIRE(info);
    CHECK(info->gcodes.front().print_z == 5.0); // sorted by height
    CHECK(server.projects.set_custom_gcodes(id, 0, *info, error) == Web::ProjectService::OpStatus::Changed);
    CHECK(server.projects.set_custom_gcodes(id, 0, *info, error) == Web::ProjectService::OpStatus::Unchanged);
    CHECK(server.projects.set_custom_gcodes(id, 3, *info, error) == Web::ProjectService::OpStatus::Refused);
    CHECK(slicing.result(id, 0)["stale"] == true);
    // The scene lists them with the plate.
    const json codes = (*server.projects.scene(id))["plates"][0]["custom_gcodes"];
    CHECK(codes["mode"] == "MultiAsSingle");
    REQUIRE(codes["gcodes"].size() == 3);
    CHECK(codes["gcodes"][2]["type"] == "ToolChange");
    CHECK(codes["gcodes"][2]["extruder"] == 2);

    const json coded = slice();
    CHECK(slicing.result(id, 0)["stale"] == false);
    // The second filament prints from the layer at 15 mm: the legend lists both, with one change.
    CHECK(coded["legend"]["filaments"].size() == 2);
    CHECK(coded["legend"]["filament_changes"].get<int>() >= 1);

    // In the G-code, each code comes at the start of its layer.
    const auto   total = (*slicing.gcode_lines(id, 0, 1, 1))["total"].get<uint64_t>();
    double       z     = 0.;
    double       pause_z = -1., custom_z = -1., tool_z = -1.;
    for (uint64_t from = 1; from <= total; from += Web::SliceService::max_gcode_lines) {
        const json block = *slicing.gcode_lines(id, 0, from, Web::SliceService::max_gcode_lines);
        for (const json& line : block["lines"]) {
            const std::string text = line.get<std::string>();
            if (text.rfind(";Z:", 0) == 0)
                z = std::stod(text.substr(3));
            else if (text == "PAUSE" && pause_z < 0.)
                pause_z = z;
            else if (text == "M117 Hello from the web")
                custom_z = z;
            else if (text == "T1" && tool_z < 0.)
                tool_z = z;
        }
    }
    CHECK(pause_z == Approx(5.0).margin(0.3));
    CHECK(custom_z == Approx(10.0).margin(0.3));
    CHECK(tool_z == Approx(15.0).margin(0.3));

    // Removing the codes makes the slice stale again.
    REQUIRE(server.projects.set_custom_gcodes(id, 0, CustomGCode::Info(), error) == Web::ProjectService::OpStatus::Changed);
    CHECK(slicing.result(id, 0)["stale"] == true);
}

TEST_CASE("Objects whose paths collide are warned of with the layer and their names", "[SliceService]")
{
    Server            server;
    Web::SliceService slicing(server.projects, server.presets, server.jobs);
    const std::string id = server.import("20mm_cube.obj");
    std::string       error;
    REQUIRE(server.projects.import_file(id, "pyramid.obj", test_model("pyramid.obj"), error));
    // Put the pyramid across the cube's side, as the desktop lets one drag an object.
    const json cube = (*server.projects.scene(id))["objects"][0]["instances"][0]["transform"];
    const auto op   = Web::parse_op({{"op", "instance.transform"},
                                     {"object", 1},
                                     {"position", {cube[12].get<double>() + 10., cube[13].get<double>(), 0.}}},
                                    error);
    REQUIRE(op);
    REQUIRE(server.projects.apply(id, *op, error) == Web::ProjectService::OpStatus::Changed);

    const auto job = slicing.start(id, 0, error);
    INFO(error);
    REQUIRE(job);
    REQUIRE(server.jobs.wait(*job, std::chrono::minutes(5)));
    const json done = *server.jobs.get(*job);
    INFO(done.dump());
    REQUIRE(done["state"] == "done");
    const json& warnings = done["result"]["gcode_warnings"];
    REQUIRE(warnings.size() == 1);
    CHECK(warnings[0]["kind"] == "conflict");
    // They meet from the first layer, whose bottom is the bed: the desktop says "layer 0, Z = 0.00mm".
    CHECK(warnings[0]["layer"] == 0);
    CHECK(warnings[0]["height"].get<double>() == Approx(0.));
    CHECK(warnings[0]["objects"].size() == 2);
    // A conflict still lets the plate print, as on the desktop.
    CHECK(done["result"]["printable"] == true);
}

TEST_CASE("Print queue publishes only the reviewed, current G-code", "[SliceService]")
{
    Server server;
    const auto id = server.import("20mm_cube.obj");
    const auto queue = server.dir.path / "Prints";
    boost::filesystem::create_directory(queue);
    Web::SliceService slicing(server.projects, server.presets, server.jobs, queue.string());
    std::string error;
    const auto unsliced = slicing.print_plan(id, nullptr);
    REQUIRE(unsliced["items"].size() == 1);
    CHECK(unsliced["items"][0].contains("issue"));
    CHECK_THROWS(slicing.queue_print(id, unsliced));
    const auto slice = slicing.start(id, 0, error);
    REQUIRE(slice);
    REQUIRE(server.jobs.wait(*slice, std::chrono::minutes(5)));
    const auto ready = slicing.print_plan(id, nullptr);
    REQUIRE(ready["items"][0].contains("slice_id"));
    CHECK(slicing.print_plan(id, 0)["items"] == ready["items"]);
    auto altered = ready;
    altered["items"][0]["slice_id"] = "old";
    CHECK_THROWS(slicing.queue_print(id, altered));
    const auto job = slicing.queue_print(id, ready);
    REQUIRE(server.jobs.wait(job, std::chrono::minutes(1)));
    const auto result = *server.jobs.get(job);
    INFO(result.dump());
    REQUIRE(result["state"] == "done");
    const auto batch = queue / result["result"]["batch"].get<std::string>();
    const auto manifest = json::parse(read_file((batch / "manifest.json").string()));
    CHECK(manifest["items"][0]["file"] == "plate-1.gcode");
    CHECK(boost::filesystem::file_size(batch / "plate-1.gcode") == slicing.result(id, 0)["gcode_size"].get<uint64_t>());
    REQUIRE(server.presets.set_filament_count(2, "#ffaa00", error));
    CHECK_THROWS(slicing.queue_print(id, ready));
}
