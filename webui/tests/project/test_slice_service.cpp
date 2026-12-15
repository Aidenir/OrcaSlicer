#include "project_test_utils.hpp"
#include "slicing/SliceService.hpp"

#include <catch2/catch_approx.hpp>
#include <catch2/catch_test_macros.hpp>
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

    // Changing the project makes the slice stale.
    REQUIRE(server.projects.import_file(id, "pyramid.obj", test_model("pyramid.obj"), error));
    CHECK(slicing.result(id, 0)["stale"] == true);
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
