// libslic3r references nanosvg's header-only implementation; each executable provides it once.
#define NANOSVG_IMPLEMENTATION
#include "nanosvg/nanosvg.h"
#define NANOSVGRAST_IMPLEMENTATION
#include "nanosvg/nanosvgrast.h"

#include "project_test_utils.hpp"
#include "project/CustomGCodes.hpp"

#include <catch2/catch_test_macros.hpp>
#include <nlohmann/json.hpp>

#include <algorithm>
#include <cstdint>
#include <cstring>
#include <string>
#include <vector>

using namespace Slic3r;
using namespace project_test;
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
    REQUIRE(server.projects.import_file(id, "pyramid.obj", test_model("pyramid.obj"), error));

    json scene = *server.projects.scene(id);
    REQUIRE(scene["objects"].size() == 2);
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
