// libslic3r references nanosvg's header-only implementation; each executable provides it once.
#define NANOSVG_IMPLEMENTATION
#include "nanosvg/nanosvg.h"
#define NANOSVGRAST_IMPLEMENTATION
#include "nanosvg/nanosvgrast.h"

#include "project_test_utils.hpp"
#include "project/CustomGCodes.hpp"

#include <catch2/catch_approx.hpp>
#include <catch2/catch_test_macros.hpp>
#include <nlohmann/json.hpp>

#include <algorithm>
#include <cstdint>
#include <cstring>
#include <string>
#include <vector>

using namespace Slic3r;
using namespace project_test;
using Catch::Approx;
using nlohmann::json;

namespace {

uint32_t u32_at(const std::vector<uint8_t>& bytes, size_t offset)
{
    uint32_t v = 0;
    std::memcpy(&v, bytes.data() + offset, 4);
    return v;
}

} // namespace

TEST_CASE("An imported model is placed on the first plate, with its mesh as a blob", "[ProjectService]")
{
    Server            server;
    const std::string id    = server.import("20mm_cube.obj");
    const json        scene = *server.projects.scene(id);

    CHECK(scene["name"] == "20mm_cube");
    REQUIRE(scene["plates"].size() == 1);
    REQUIRE(scene["objects"].size() == 1);
    const json& object = scene["objects"][0];
    REQUIRE(object["volumes"].size() == 1);
    REQUIRE(object["instances"].size() == 1);
    const json& instance = object["instances"][0];
    CHECK(instance["plate"] == 0);
    CHECK(instance["inside"] == true);
    CHECK(instance["bbox"]["min"][2].get<double>() == 0.);
    CHECK(instance["bbox"]["max"][2].get<double>() == 20.);
    CHECK(instance["transform"].size() == 16);

    const auto blob = server.blobs.get(object["volumes"][0]["mesh"].get<std::string>());
    REQUIRE(blob);
    REQUIRE(blob->size() == 16 + 8 * 12 + 12 * 12);
    CHECK(std::string(blob->begin(), blob->begin() + 4) == "OMSH");
    CHECK(u32_at(*blob, 4) == 1);
    CHECK(u32_at(*blob, 8) == 8);
    CHECK(u32_at(*blob, 12) == 12);
}

TEST_CASE("Objects imported one after another do not overlap, and deleting one frees its mesh", "[ProjectService]")
{
    Server            server;
    const std::string id = server.import("20mm_cube.obj");
    std::string       error;
    // The first object goes to the middle of the plate; the next beside it, and the first stays.
    const json cube = (*server.projects.scene(id))["objects"][0]["instances"][0]["transform"];
    CHECK(cube[12].get<double>() == Approx(125.).margin(1e-6));
    CHECK(cube[13].get<double>() == Approx(125.).margin(1e-6));
    REQUIRE(server.projects.import_file(id, "pyramid.obj", test_model("pyramid.obj"), error));

    json scene = *server.projects.scene(id);
    REQUIRE(scene["objects"].size() == 2);
    CHECK(scene["objects"][0]["instances"][0]["transform"] == cube);
    CHECK(scene["objects"][1]["instances"][0]["plate"] == 0);
    const json& a = scene["objects"][0]["instances"][0]["bbox"];
    const json& b = scene["objects"][1]["instances"][0]["bbox"];
    // Apart by the desktop's gap: each object keeps its brim width, 1 mm without supports, free.
    double gap = 0;
    for (int axis : {0, 1})
        gap = std::max({gap, b["min"][axis].get<double>() - a["max"][axis].get<double>(),
                        a["min"][axis].get<double>() - b["max"][axis].get<double>()});
    CHECK(gap >= 2.0 - 1e-3);
    const std::string pyramid_mesh = scene["objects"][1]["volumes"][0]["mesh"].get<std::string>();
    const uint64_t    revision     = scene["revision"].get<uint64_t>();

    REQUIRE(server.projects.apply(id, Web::DeleteObjects{{1}}, error) == Web::ProjectService::OpStatus::Changed);
    scene = *server.projects.scene(id);
    CHECK(scene["objects"].size() == 1);
    CHECK(scene["revision"].get<uint64_t>() > revision);
    CHECK_FALSE(server.blobs.get(pyramid_mesh));
}

TEST_CASE("An object is imported to the plate asked for, and to none that is not there", "[ProjectService]")
{
    Server            server;
    const std::string id = server.import("20mm_cube.obj");
    std::string       error;
    REQUIRE(server.projects.apply(id, Web::AddPlate{}, error) == Web::ProjectService::OpStatus::Changed);
    CHECK_FALSE(server.projects.import_file(id, "pyramid.obj", test_model("pyramid.obj"), error, std::nullopt, 2));
    REQUIRE(server.projects.import_file(id, "pyramid.obj", test_model("pyramid.obj"), error, std::nullopt, 1));
    const json scene = *server.projects.scene(id);
    CHECK(scene["objects"][0]["instances"][0]["plate"] == 0);
    CHECK(scene["objects"][1]["instances"][0]["plate"] == 1);
}

TEST_CASE("A file that is not a model is refused", "[ProjectService]")
{
    Server            server;
    const std::string id = server.projects.create("");
    std::string       error;
    CHECK_FALSE(server.projects.import_file(id, "broken.stl", "not an STL", error));
    CHECK_FALSE(error.empty());
    CHECK(server.projects.scene(id)->at("objects").empty());
}

TEST_CASE("Layer codes are read in libslic3r's JSON shape, and malformed ones refused", "[ProjectService]")
{
    std::string error;
    const json  good = json::parse(R"({"mode": "SingleExtruder", "gcodes": [
        {"print_z": 2.4, "type": "Custom", "extruder": 1, "extra": "M117 Hi"},
        {"print_z": 0.6, "type": "PausePrint", "extruder": 1}]})");
    const auto info = Web::parse_custom_gcodes(good, error);
    REQUIRE(info);
    CHECK(info->mode == CustomGCode::SingleExtruder);
    REQUIRE(info->gcodes.size() == 2);
    CHECK(info->gcodes[0].type == CustomGCode::PausePrint);
    // The JSON written back is what libslic3r reads.
    CustomGCode::Info read;
    read.from_json(Web::custom_gcodes_json(*info));
    CHECK(read == *info);

    for (const char* bad : {R"([])", R"({"gcodes": {}})", R"({"mode": "Both", "gcodes": []})",
                            R"({"gcodes": [{"print_z": 1, "type": "Explode", "extruder": 1}]})",
                            R"({"gcodes": [{"print_z": -1, "type": "Custom", "extruder": 1}]})",
                            R"({"gcodes": [{"print_z": 1, "type": "Custom", "extruder": 0}]})",
                            R"({"gcodes": [{"print_z": 1, "type": "Custom", "extruder": 1, "extra": 5}]})"}) {
        INFO(bad);
        CHECK_FALSE(Web::parse_custom_gcodes(json::parse(bad), error));
        CHECK_FALSE(error.empty());
    }
}

TEST_CASE("Local process overrides inherit, reset and follow project undo", "[ProjectService]")
{
    Server server;
    const auto id = server.import("20mm_cube.obj");
    const auto object = server.projects.scene(id)->at("objects").at(0);
    const json target = {{"object", object["id"]}};
    auto settings = [&](json body) {
        body["revision"] = *server.projects.revision(id);
        return server.projects.settings(id, body);
    };
    json edit = target;
    edit["key"] = "wall_loops";
    edit["value"] = "6";
    const auto revision = *server.projects.revision(id);
    CHECK(settings(edit)["values"]["wall_loops"] == "6");
    edit["revision"] = revision;
    CHECK_THROWS(server.projects.settings(id, edit));
    edit["part"] = object["volumes"][0]["id"];
    json part = target;
    part["part"] = edit["part"];
    CHECK(settings(part)["values"]["wall_loops"] == "6");
    edit["value"] = "4";
    CHECK(settings(edit)["values"]["wall_loops"] == "4");
    edit.erase("value");
    CHECK(settings(edit)["values"]["wall_loops"] == "6");
    std::string error;
    REQUIRE(server.projects.undo(id, false, error) == Web::ProjectService::OpStatus::Changed);
    CHECK(settings(part)["values"]["wall_loops"] == "4");

    edit.erase("part");
    edit["range"] = {1., 5.};
    edit["value"] = "3";
    CHECK(settings(edit)["values"]["wall_loops"] == "3");
    edit["range"] = {4., 7.};
    CHECK_THROWS(settings(edit));
    edit["range"] = {1., 5.};
    edit.erase("value");
    CHECK(settings(edit)["modified"].empty());
    CHECK(server.projects.scene(id)->at("objects")[0]["ranges"].empty());
    edit["key"] = "printer_settings_id";
    edit["value"] = "other";
    CHECK_THROWS(settings(edit));
    CHECK(server.projects.scene(id)->at("plates")[0]["customized"] == false);
    CHECK(settings({{"plate", 0}, {"key", "skirt_start_angle"}, {"value", "45"}})["values"]["skirt_start_angle"] == "45");
    // The plate's settings icon shows it has its own.
    CHECK(server.projects.scene(id)->at("plates")[0]["customized"] == true);
    Model model;
    DynamicPrintConfig overrides;
    uint64_t rev = 0;
    REQUIRE(server.projects.plate_model(id, 0, model, rev, error, nullptr, &overrides));
    CHECK(overrides.option("skirt_start_angle")->serialize() == "45");
}

TEST_CASE("Load... adds a file to an object as one part or modifier, an undo step of its own", "[ProjectService]")
{
    Server            server;
    const std::string id = server.import("20mm_cube.obj");
    std::string       error;
    REQUIRE(server.projects.import_file(id, "pyramid.obj", test_model("pyramid.obj"), error,
                                        Web::ProjectService::Into{0, int(ModelVolumeType::PARAMETER_MODIFIER)}));
    json scene = *server.projects.scene(id);
    REQUIRE(scene["objects"].size() == 1);
    REQUIRE(scene["objects"][0]["volumes"].size() == 2);
    CHECK(scene["objects"][0]["volumes"][1]["name"] == "pyramid.obj");
    CHECK(scene["objects"][0]["volumes"][1]["type"] == "modifier");
    CHECK(scene["undo"] == "Load Modifier");

    CHECK_FALSE(server.projects.import_file(id, "pyramid.obj", test_model("pyramid.obj"), error, Web::ProjectService::Into{3, 0}));
    CHECK(server.projects.undo(id, false, error) == Web::ProjectService::OpStatus::Changed);
    CHECK(server.projects.scene(id)->at("objects")[0]["volumes"].size() == 1);
}

TEST_CASE("Plate filament orders survive slicing snapshots and adapt to the slot count", "[ProjectService]")
{
    Server server;
    const auto id = server.import("20mm_cube.obj");
    std::string error;
    REQUIRE(server.presets.set_filament_count(2, "#ffaa00", error));
    auto apply = [&](const json& sequences) {
        return server.projects.settings(id, {{"revision", *server.projects.revision(id)}, {"plate", 0}, {"sequences", sequences}});
    };
    const json ranges = json::array({{{"from", 2}, {"to", 4}, {"order", {1, 2}}}, {{"from", 5}, {"order", {2, 1}}}});
    const json custom = {{"first", {2, 1}}, {"other", ranges}};
    CHECK(apply(custom)["sequences"] == custom);
    const auto revision = server.projects.revision(id);
    auto invalid = custom;
    invalid["first"] = {2, 2};
    CHECK_THROWS(apply(invalid));
    invalid = custom;
    invalid["other"][1]["from"] = 4;
    CHECK_THROWS(apply(invalid));
    CHECK(server.projects.revision(id) == revision);
    Model model;
    DynamicPrintConfig overrides;
    uint64_t rev = 0;
    REQUIRE(server.projects.plate_model(id, 0, model, rev, error, nullptr, &overrides));
    CHECK(overrides.opt_int("other_layers_print_sequence_nums") == 2);
    CHECK(overrides.option<ConfigOptionInts>("first_layer_print_sequence")->values == std::vector<int>{2, 1});
    REQUIRE(server.presets.set_filament_count(3, "#00ffaa", error));
    REQUIRE(server.projects.plate_model(id, 0, model, rev, error, nullptr, &overrides));
    CHECK(overrides.option<ConfigOptionInts>("first_layer_print_sequence")->values == std::vector<int>{2, 1, 3});
    REQUIRE(server.presets.set_filament_count(1, "", error));
    REQUIRE(server.projects.plate_model(id, 0, model, rev, error, nullptr, &overrides));
    CHECK(overrides.option<ConfigOptionInts>("other_layers_print_sequence")->values == std::vector<int>{2, 4, 1, 5, INT_MAX, 1});
    apply({{"first", json::array()}, {"other", json::array()}});
    REQUIRE(server.projects.plate_model(id, 0, model, rev, error, nullptr, &overrides));
    CHECK(overrides.empty());
    REQUIRE(server.projects.undo(id, false, error) == Web::ProjectService::OpStatus::Changed);
    REQUIRE(server.projects.plate_model(id, 0, model, rev, error, nullptr, &overrides));
    CHECK(overrides.opt_int("other_layers_print_sequence_nums") == 2);
}
