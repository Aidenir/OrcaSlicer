// libslic3r references nanosvg's header-only implementation; each executable provides it once.
#define NANOSVG_IMPLEMENTATION
#include "nanosvg/nanosvg.h"
#define NANOSVGRAST_IMPLEMENTATION
#include "nanosvg/nanosvgrast.h"

#include "presets/PresetService.hpp"

#include "libslic3r/PrintConfig.hpp"
#include "libslic3r/Utils.hpp"

#include <catch2/catch_test_macros.hpp>
#include <nlohmann/json.hpp>

#include <boost/filesystem/operations.hpp>
#include <boost/filesystem/path.hpp>

#include <algorithm>
#include <string>
#include <vector>

using namespace Slic3r;
using nlohmann::json;

namespace {

// A fresh data directory, set as libslic3r's, removed at the end of the test.
struct DataDir
{
    boost::filesystem::path path;

    DataDir()
    {
        set_resources_dir(ORCA_SOURCE_RESOURCES_DIR);
        path = boost::filesystem::temp_directory_path() / boost::filesystem::unique_path("orca-web-presets-%%%%-%%%%");
        boost::filesystem::create_directories(path);
        set_data_dir(path.string());
    }
    ~DataDir()
    {
        boost::system::error_code ec;
        boost::filesystem::remove_all(path, ec);
    }
};

std::vector<std::string> names(const json& list)
{
    std::vector<std::string> out;
    for (const json& preset : list)
        out.push_back(preset["name"].get<std::string>());
    return out;
}

bool contains(const std::vector<std::string>& list, const std::string& name)
{
    return std::find(list.begin(), list.end(), name) != list.end();
}

void load(Web::PresetService& service)
{
    std::string error;
    INFO(error);
    REQUIRE(service.load(error));
}

} // namespace

TEST_CASE("A new data directory offers the generic printers, with a process and a filament for them", "[PresetService]")
{
    DataDir             dir;
    Web::PresetService service;
    load(service);

    const json state    = service.state();
    const auto printers = names(state["printer"]["presets"]);
    CHECK(contains(printers, "MyKlipper 0.4 nozzle"));
    CHECK(contains(printers, state["printer"]["selected"].get<std::string>()));
    CHECK(contains(names(state["print"]["presets"]), state["print"]["selected"].get<std::string>()));
    REQUIRE(state["filament"]["selected"].size() == 1);
    CHECK(contains(names(state["filament"]["presets"]), state["filament"]["selected"][0].get<std::string>()));
    CHECK(state["filament"]["colors"].size() == 1);
    CHECK(state["bed"]["area"].size() >= 3);
    CHECK(state["bed"]["height"].get<double>() > 0);
}

TEST_CASE("A selected printer is still selected after a restart", "[PresetService]")
{
    DataDir dir;
    {
        Web::PresetService service;
        load(service);
        std::string error;
        INFO(error);
        REQUIRE(service.select("printer", "MyKlipper 0.6 nozzle", 0, error));
        CHECK(service.state()["printer"]["selected"] == "MyKlipper 0.6 nozzle");
    }
    Web::PresetService restarted;
    load(restarted);
    CHECK(restarted.state()["printer"]["selected"] == "MyKlipper 0.6 nozzle");
}

TEST_CASE("A preset that is not offered cannot be selected", "[PresetService]")
{
    DataDir             dir;
    Web::PresetService service;
    load(service);
    const json before = service.state();

    std::string error;
    CHECK_FALSE(service.select("printer", "No Such Printer", 0, error));
    CHECK(error.find("No Such Printer") != std::string::npos);
    CHECK_FALSE(service.select("filament", before["filament"]["selected"][0].get<std::string>(), 5, error));
    CHECK_FALSE(service.select("material", "x", 0, error));
    CHECK(service.state() == before);
}

TEST_CASE("Installing a printer model selects its printer and offers its processes", "[PresetService]")
{
    DataDir             dir;
    Web::PresetService service;
    load(service);

    std::string error;
    INFO(error);
    REQUIRE(service.set_installed_variants("Voxelab", "Voxelab Aquila X2", {"0.4"}, error));
    const json state = service.state();
    CHECK(state["printer"]["selected"] == "Voxelab Aquila X2 0.4 nozzle");
    CHECK(contains(names(state["print"]["presets"]), state["print"]["selected"].get<std::string>()));
    // the printer's own processes, which Orca names "@Voxelab AquilaX2"
    CHECK(state["print"]["selected"].get<std::string>().find("AquilaX2") != std::string::npos);

    bool       listed  = false;
    const json catalog = service.catalog(); // kept: a loop over a temporary's member would outlive it
    for (const json& vendor : catalog["vendors"])
        for (const json& model : vendor["models"])
            if (vendor["id"] == "Voxelab" && model["id"] == "Voxelab Aquila X2") {
                listed = true;
                CHECK(model["installed"] == json::array({"0.4"}));
            }
    CHECK(listed);

    REQUIRE(service.set_installed_variants("Voxelab", "Voxelab Aquila X2", {}, error));
    CHECK_FALSE(contains(names(service.state()["printer"]["presets"]), "Voxelab Aquila X2 0.4 nozzle"));
}

TEST_CASE("A printer model or variant the resources do not ship cannot be installed", "[PresetService]")
{
    DataDir             dir;
    Web::PresetService service;
    load(service);

    std::string error;
    CHECK_FALSE(service.set_installed_variants("Voxelab", "No Such Model", {"0.4"}, error));
    CHECK_FALSE(service.set_installed_variants("Voxelab", "Voxelab Aquila X2", {"0.9"}, error));
    CHECK(error.find("0.9") != std::string::npos);
}

TEST_CASE("The config to slice with is made of the selected presets", "[PresetService]")
{
    DataDir             dir;
    Web::PresetService service;
    load(service);
    const json state = service.state();

    const DynamicPrintConfig config = service.full_config();
    CHECK(config.opt_string("printer_settings_id") == state["printer"]["selected"].get<std::string>());
    CHECK(config.opt_string("print_settings_id") == state["print"]["selected"].get<std::string>());
}

TEST_CASE("The printer card shows the printer's model, picture and variants", "[PresetService]")
{
    DataDir             dir;
    Web::PresetService service;
    load(service);
    std::string error;
    INFO(error);
    REQUIRE(service.select("printer", "MyKlipper 0.4 nozzle", 0, error));

    const json printer = service.state()["printer"];
    CHECK(printer["model"]["vendor"] == "Custom");
    CHECK(printer["model"]["id"] == "Generic Klipper Printer");
    CHECK(printer["model"]["cover"] == true);
    CHECK(printer["variant"] == "0.4");
    CHECK(printer["variants"] == json::array({"0.2", "0.4", "0.6", "0.8"}));
    CHECK(printer["dirty"] == false);

    CHECK_FALSE(service.cover_path("Custom", "Generic Klipper Printer").empty());
    CHECK(service.cover_path("Custom", "../Custom/Generic Klipper Printer").empty());
    CHECK(service.cover_path("NoSuchVendor", "Generic Klipper Printer").empty());
}

TEST_CASE("Picking a variant switches to the printer of that nozzle", "[PresetService]")
{
    DataDir             dir;
    Web::PresetService service;
    load(service);
    std::string error;
    INFO(error);
    REQUIRE(service.select("printer", "MyKlipper 0.4 nozzle", 0, error));

    REQUIRE(service.select_variant("0.6", error));
    CHECK(service.state()["printer"]["selected"] == "MyKlipper 0.6 nozzle");
    CHECK(service.state()["printer"]["variant"] == "0.6");

    CHECK_FALSE(service.select_variant("0.9", error));
    CHECK(service.state()["printer"]["selected"] == "MyKlipper 0.6 nozzle");
}

TEST_CASE("Settings of the process and the printer can be changed, and are sliced with", "[PresetService]")
{
    DataDir             dir;
    Web::PresetService service;
    load(service);
    std::string error;

    json config;
    REQUIRE(service.edited_config("print", config, error));
    CHECK(config["preset"] == service.state()["print"]["selected"]);
    REQUIRE(config["values"].contains("layer_height"));
    CHECK(config["modified"].empty());

    // A height that the selected process does not already have.
    const std::string height = config["values"]["layer_height"] == "0.12" ? "0.16" : "0.12";
    REQUIRE(service.edit_config("print", json::array({{{"key", "layer_height"}, {"value", height}}}), error));
    REQUIRE(service.edited_config("print", config, error));
    CHECK(config["values"]["layer_height"] == height);
    CHECK(config["modified"] == json::array({"layer_height"}));
    CHECK(service.state()["print"]["dirty"] == true);
    CHECK(service.full_config().opt_float("layer_height") == std::stod(height));

    // One element of a vector setting.
    CHECK(service.edit_config("printer", json::array({{{"key", "nozzle_diameter"}, {"value", "0.5"}, {"index", 0}}}), error));
    CHECK(error.empty());
    CHECK(service.full_config().option<ConfigOptionFloats>("nozzle_diameter")->values.front() == 0.5);
    CHECK(service.state()["printer"]["dirty"] == true);

    // A bad value, an unknown setting or another preset type changes nothing.
    const uint64_t generation = service.generation();
    CHECK_FALSE(service.edit_config("print",
                                    json::array({{{"key", "wall_loops"}, {"value", "7"}}, {{"key", "layer_height"}, {"value", "thick"}}}),
                                    error));
    CHECK(error.find("layer_height") != std::string::npos);
    CHECK_FALSE(service.edit_config("print", json::array({{{"key", "no_such_setting"}, {"value", "1"}}}), error));
    CHECK_FALSE(service.edit_config("print", json::array({{{"key", "nozzle_diameter"}, {"value", "0.6"}}}), error));
    CHECK_FALSE(service.edit_config("filament", json::array(), error));
    CHECK_FALSE(service.edited_config("filament", config, error));
    CHECK(service.generation() == generation);
    CHECK(service.full_config().opt_int("wall_loops") != 7);
    CHECK(service.full_config().opt_float("layer_height") == std::stod(height));
}
