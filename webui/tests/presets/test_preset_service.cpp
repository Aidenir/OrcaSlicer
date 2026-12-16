// libslic3r references nanosvg's header-only implementation; each executable provides it once.
#define NANOSVG_IMPLEMENTATION
#include "nanosvg/nanosvg.h"
#define NANOSVGRAST_IMPLEMENTATION
#include "nanosvg/nanosvgrast.h"

#include "presets/PresetService.hpp"
#include "presets/PresetArchive.hpp"
#include "libslic3r/AppConfig.hpp"
#include "libslic3r/Preset.hpp"
#include "libslic3r/PresetBundle.hpp"

#include "libslic3r/PrintConfig.hpp"
#include "libslic3r/Utils.hpp"

#include <catch2/catch_test_macros.hpp>
#include <catch2/matchers/catch_matchers_floating_point.hpp>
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
    // A plain printer, with its default process, where the desktop's wizard would have the user pick.
    CHECK(state["printer"]["selected"] == "MyKlipper 0.4 nozzle");
    CHECK(state["print"]["selected"] == "0.20mm Standard @MyKlipper");
    CHECK(contains(names(state["print"]["presets"]), state["print"]["selected"].get<std::string>()));
    REQUIRE(state["filament"]["selected"].size() == 1);
    CHECK(contains(names(state["filament"]["presets"]), state["filament"]["selected"][0].get<std::string>()));
    CHECK(state["filament"]["colors"].size() == 1);
    CHECK(state["bed"]["area"].size() >= 3);
    CHECK(state["bed"]["height"].get<double>() > 0);
    // The bed types a plate may choose (PlateSettingsDialog): MyKlipper takes them all, but only the one.
    CHECK(state["bed"]["types"].size() == print_config_def.get("curr_bed_type")->enum_values.size());
    CHECK(state["bed"]["types_selectable"] == false);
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

TEST_CASE("Flush volumes are calculated for the Centauri Carbon 2 only", "[PresetService]")
{
    DataDir             dir;
    Web::PresetService service;
    load(service);
    std::string error;
    auto must = [&](bool ok) {
        INFO(error);
        REQUIRE(ok);
    };
    must(service.set_filament_count(2, "#000000", error));
    must(service.set_filament_count(3, "#F8F8F8", error)); // an off-white
    auto matrix     = [&] { return service.full_config().option<ConfigOptionFloats>("flush_volumes_matrix")->values; };
    auto multiplier = [&] { return service.full_config().option<ConfigOptionFloats>("flush_multiplier")->get_at(0); };
    const auto black_to_white = 1 * 3 + 2, white_to_black = 2 * 3 + 1;

    // Other printers keep what a project is created with.
    CHECK_THAT(multiplier(), Catch::Matchers::WithinAbs(0.3, 1e-6));
    CHECK_THAT(matrix()[black_to_white], Catch::Matchers::WithinAbs(280., 1e-6));
    CHECK_THAT(matrix()[white_to_black], Catch::Matchers::WithinAbs(280., 1e-6));

    // The Centauri Carbon 2 gets ElegooSlicer's multiplier and its fixed volumes for hard changes.
    must(service.set_installed_variants("Elegoo", "Elegoo Centauri Carbon 2", {"0.4"}, error));
    must(service.set_filament_count(2, "", error));
    must(service.set_filament_count(3, "#F8F8F8", error));
    must(service.set_filament_count(4, "#000000", error));
    REQUIRE(matrix().size() == 16);
    CHECK_THAT(multiplier(), Catch::Matchers::WithinAbs(1.0, 1e-6));
    const double black_to_white_of_4 = matrix()[3 * 4 + 2];
    CHECK_THAT(black_to_white_of_4, Catch::Matchers::WithinAbs(900., 1e-6));
    CHECK(matrix()[2 * 4 + 3] < 900.);

    Web::PresetService restarted;
    load(restarted);
    CHECK(restarted.full_config().option<ConfigOptionFloats>("flush_volumes_matrix")->values == matrix());

    must(service.select("printer", "MyKlipper 0.4 nozzle", 0, error));
    CHECK_THAT(multiplier(), Catch::Matchers::WithinAbs(0.3, 1e-6));
    CHECK_THAT(matrix()[3 * 4 + 2], Catch::Matchers::WithinAbs(280., 1e-6));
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
    CHECK_FALSE(service.edit_config("unknown", json::array(), error));
    CHECK_FALSE(service.edited_config("unknown", config, error));
    CHECK(service.generation() == generation);
    CHECK(service.full_config().opt_int("wall_loops") != 7);
    CHECK(service.full_config().opt_float("layer_height") == std::stod(height));
}

namespace {

// A layer height that the edited process does not have, nor any bundled process.
std::string new_layer_height(const Web::PresetService& service)
{
    json        config;
    std::string error;
    REQUIRE(service.edited_config("print", config, error));
    return config["values"]["layer_height"] == "0.13" ? "0.14" : "0.13";
}

void edit(Web::PresetService& service, const std::string& type, const std::string& key, const std::string& value)
{
    std::string error;
    INFO(error);
    REQUIRE(service.edit_config(type, json::array({{{"key", key}, {"value", value}}}), error));
}

std::string value_of(const Web::PresetService& service, const std::string& type, const std::string& key)
{
    json        config;
    std::string error;
    REQUIRE(service.edited_config(type, config, error));
    return config["values"][key].get<std::string>();
}

std::string kind_of(const json& list, const std::string& name)
{
    for (const json& preset : list)
        if (preset["name"] == name)
            return preset["kind"].get<std::string>();
    return {};
}

// Another process the printer offers than the selected one.
std::string other_process(const Web::PresetService& service)
{
    const json state = service.state();
    for (const std::string& name : names(state["print"]["presets"]))
        if (name != state["print"]["selected"])
            return name;
    FAIL("the printer offers a single process");
    return {};
}

} // namespace

TEST_CASE("Preset names are checked as the desktop's save dialog checks them", "[PresetService]")
{
    DataDir             dir;
    Web::PresetService service;
    load(service);
    std::string error;
    json        check;

    const auto reason = [&](const std::string& name) {
        REQUIRE(service.check_name("print", name, check, error));
        return check["reason"].get<std::string>();
    };
    CHECK(reason("My process") == "");
    CHECK(check["status"] == "valid");
    CHECK(reason(service.state()["print"]["selected"].get<std::string>()) == "system_overwrite");
    CHECK(check["status"] == "invalid");
    CHECK(reason("a/b") == "illegal_characters");
    CHECK(reason("") == "empty");
    CHECK(reason(" x") == "leading_space");
    CHECK(reason("x ") == "trailing_space");
    CHECK(reason("CON") == "reserved");
    CHECK(reason("x (modified)") == "illegal_suffix");
    CHECK(reason(std::string(231, 'x')) == "too_long");
    CHECK_FALSE(service.check_name("unknown", "x", check, error));
}

TEST_CASE("An edited system process is saved as a new user preset", "[PresetService]")
{
    DataDir           dir;
    const std::string height = [] {
        Web::PresetService service;
        load(service);
        return new_layer_height(service);
    }();
    std::string system_process;
    {
        Web::PresetService service;
        load(service);
        system_process = service.state()["print"]["selected"].get<std::string>();
        edit(service, "print", "layer_height", height);

        // A system preset is only saved under a new name.
        std::string error;
        CHECK_FALSE(service.save_preset("print", "", false, error));
        CHECK(error == "Overwriting a system profile is not allowed.");
        CHECK_FALSE(service.save_preset("print", system_process, false, error));
        CHECK_FALSE(service.save_preset("print", "a:b", false, error));
        CHECK(service.state()["print"]["dirty"] == true);

        INFO(error);
        REQUIRE(service.save_preset("print", "My process", false, error));
        const json state = service.state();
        CHECK(state["print"]["selected"] == "My process");
        CHECK(state["print"]["dirty"] == false);
        CHECK(kind_of(state["print"]["presets"], "My process") == "user");
        CHECK(kind_of(state["print"]["presets"], system_process) == "system");
        CHECK(value_of(service, "print", "layer_height") == height);
        CHECK(value_of(service, "print", "inherits") == system_process);
        CHECK(service.full_config().opt_string("print_settings_id") == "My process");
    }
    // Saved in the data directory, and still selected.
    Web::PresetService restarted;
    load(restarted);
    CHECK(restarted.state()["print"]["selected"] == "My process");
    CHECK(value_of(restarted, "print", "layer_height") == height);

    // A user preset is saved over itself.
    edit(restarted, "print", "wall_loops", "5");
    std::string error;
    INFO(error);
    REQUIRE(restarted.save_preset("print", "", false, error));
    CHECK(restarted.state()["print"]["dirty"] == false);
    CHECK(restarted.state()["print"]["selected"] == "My process");
    CHECK(value_of(restarted, "print", "wall_loops") == "5");

    // Saving under the name of another user preset overwrites it, as the dialog warns.
    REQUIRE(restarted.select("print", system_process, 0, error));
    json check;
    REQUIRE(restarted.check_name("print", "My process", check, error));
    CHECK(check["status"] == "warning");
    CHECK(check["reason"] == "exists");
    edit(restarted, "print", "wall_loops", "4");
    REQUIRE(restarted.save_preset("print", "My process", false, error));
    CHECK(restarted.state()["print"]["selected"] == "My process");
    CHECK(value_of(restarted, "print", "wall_loops") == "4");
}

TEST_CASE("A printer preset is saved as a user preset that inherits it", "[PresetService]")
{
    DataDir             dir;
    Web::PresetService service;
    load(service);
    std::string error;
    INFO(error);
    REQUIRE(service.select("printer", "MyKlipper 0.4 nozzle", 0, error));
    edit(service, "printer", "retraction_length", "1.5");
    REQUIRE(service.save_preset("printer", "My printer", false, error));
    const json state = service.state();
    CHECK(state["printer"]["selected"] == "My printer");
    CHECK(state["printer"]["dirty"] == false);
    CHECK(value_of(service, "printer", "inherits") == "MyKlipper 0.4 nozzle");
    // Still a printer of the same model, with the processes made for it.
    CHECK(state["printer"]["model"]["id"] == "Generic Klipper Printer");
    CHECK(contains(names(state["print"]["presets"]), state["print"]["selected"].get<std::string>()));
}

TEST_CASE("Discarding the changes of a preset restores its saved settings", "[PresetService]")
{
    DataDir             dir;
    Web::PresetService service;
    load(service);
    const std::string before = value_of(service, "print", "layer_height");
    edit(service, "print", "layer_height", new_layer_height(service));

    std::string error;
    REQUIRE(service.discard_changes("print", error));
    CHECK(service.state()["print"]["dirty"] == false);
    CHECK(value_of(service, "print", "layer_height") == before);
    CHECK_FALSE(service.discard_changes("unknown", error));
}

TEST_CASE("Another preset is selected over unsaved changes only when told what becomes of them", "[PresetService]")
{
    DataDir             dir;
    Web::PresetService service;
    load(service);
    std::string error;
    REQUIRE(service.select("printer", "MyKlipper 0.4 nozzle", 0, error));
    const std::string process = service.state()["print"]["selected"].get<std::string>();
    const std::string other   = other_process(service);
    const std::string height  = new_layer_height(service);
    edit(service, "print", "layer_height", height);

    // Refused, with the settings that would be lost.
    std::vector<std::string> modified;
    CHECK_FALSE(service.select("print", other, 0, error, Web::PresetService::Unsaved::Refuse, &modified));
    CHECK(modified == std::vector<std::string>{"layer_height"});
    CHECK(service.state()["print"]["selected"] == process);
    CHECK(service.state()["print"]["dirty"] == true);
    // Selecting the edited preset again keeps its changes.
    CHECK(service.select("print", process, 0, error));
    CHECK(value_of(service, "print", "layer_height") == height);

    // Transferred to the other process.
    INFO(error);
    REQUIRE(service.select("print", other, 0, error, Web::PresetService::Unsaved::Transfer));
    CHECK(service.state()["print"]["selected"] == other);
    CHECK(service.state()["print"]["dirty"] == true);
    CHECK(value_of(service, "print", "layer_height") == height);

    // Discarded.
    REQUIRE(service.select("print", process, 0, error, Web::PresetService::Unsaved::Discard));
    CHECK(service.state()["print"]["selected"] == process);
    CHECK(service.state()["print"]["dirty"] == false);
    CHECK(value_of(service, "print", "layer_height") != height);

    // A printer's changes cannot be transferred, nor left by picking a variant.
    edit(service, "printer", "retraction_length", "1.5");
    modified.clear();
    CHECK_FALSE(service.select("printer", "MyKlipper 0.6 nozzle", 0, error, Web::PresetService::Unsaved::Transfer, &modified));
    CHECK(modified.empty());
    CHECK_FALSE(service.select_variant("0.6", error, Web::PresetService::Unsaved::Refuse, &modified));
    CHECK(modified == std::vector<std::string>{"retraction_length"});
    CHECK(service.state()["printer"]["selected"] == "MyKlipper 0.4 nozzle");
    REQUIRE(service.select("printer", "MyKlipper 0.6 nozzle", 0, error, Web::PresetService::Unsaved::Discard));
    CHECK(service.state()["printer"]["selected"] == "MyKlipper 0.6 nozzle");
    CHECK(service.state()["printer"]["dirty"] == false);
}

TEST_CASE("A user preset is deleted and its parent selected", "[PresetService]")
{
    DataDir             dir;
    Web::PresetService service;
    load(service);
    std::string error;
    INFO(error);
    const std::string system_process = service.state()["print"]["selected"].get<std::string>();
    CHECK_FALSE(service.delete_preset("print", system_process, error));

    edit(service, "print", "wall_loops", "5");
    REQUIRE(service.save_preset("print", "My process", false, error));
    CHECK_FALSE(service.delete_preset("print", "Not selected", error));
    REQUIRE(service.delete_preset("print", "My process", error));
    CHECK(service.state()["print"]["selected"] == system_process);
    CHECK_FALSE(contains(names(service.state()["print"]["presets"]), "My process"));

    // A preset that another inherits stays.
    edit(service, "print", "wall_loops", "5");
    REQUIRE(service.save_preset("print", "Base process", true, error));
    CHECK(value_of(service, "print", "inherits") == "");
    edit(service, "print", "wall_loops", "6");
    REQUIRE(service.save_preset("print", "Child process", false, error));
    CHECK(value_of(service, "print", "inherits") == "Base process");
    REQUIRE(service.select("print", "Base process", 0, error));
    std::vector<std::string> blocking;
    CHECK_FALSE(service.delete_preset("print", "Base process", error, &blocking));
    CHECK(blocking == std::vector<std::string>{"Child process"});
    CHECK(service.state()["print"]["selected"] == "Base process");

    Web::PresetService restarted;
    load(restarted);
    CHECK_FALSE(contains(names(restarted.state()["print"]["presets"]), "My process"));
    CHECK(contains(names(restarted.state()["print"]["presets"]), "Child process"));
}

TEST_CASE("Process questions leave the batch pending until answered against the same presets", "[PresetService]")
{
    DataDir dir;
    Web::PresetService service;
    load(service);
    std::string error;
    json before, after, question;
    REQUIRE(service.edited_config("print", before, error));
    const auto generation = service.generation();
    const json changes = json::array({{{"key", "wall_loops"}, {"value", "3"}}, {{"key", "spiral_mode"}, {"value", "1"}}});
    REQUIRE_FALSE(service.edit_config("print", changes, error, json::object(), &question));
    REQUIRE(question.at("id") == "spiral_mode");
    REQUIRE(service.edited_config("print", after, error));
    CHECK(before == after);
    CHECK(service.generation() == generation);
    json reply = {{"answers", {{"spiral_mode", true}}}, {"generation", generation}};
    SECTION("accept") {
        REQUIRE(service.edit_config("print", changes, error, reply));
        REQUIRE(service.edited_config("print", after, error));
        CHECK(after["values"]["wall_loops"] == "1");
        CHECK(after["hidden"].contains("sparse_infill_pattern"));
        CHECK(after["disabled"].contains("top_shell_thickness"));
        CHECK(service.full_config().opt_bool("spiral_mode"));
    }
    SECTION("decline") {
        reply["answers"]["spiral_mode"] = false;
        REQUIRE(service.edit_config("print", changes, error, reply));
        CHECK_FALSE(service.full_config().opt_bool("spiral_mode"));
        CHECK(service.full_config().opt_int("wall_loops") == 3);
    }
    SECTION("another edit intervened") {
        REQUIRE(service.edit_config("print", json::array({{{"key", "wall_loops"}, {"value", "4"}}}), error));
        REQUIRE_FALSE(service.edit_config("print", changes, error, reply, &question));
        CHECK(question["error"] == "stale_config");
        CHECK(service.full_config().opt_int("wall_loops") == 4);
    }
}

TEST_CASE("Filament edits reach slicing and Save As targets the selected slot", "[PresetService]")
{
    DataDir dir;
    Web::PresetService service;
    load(service);
    std::string error;
    const auto original = service.state()["filament"]["selected"][0].get<std::string>();
    REQUIRE(service.set_filament_count(2, "#ffaa00", error));
    REQUIRE(service.select("filament", original, 1, error));
    REQUIRE(service.edit_config("filament", json::array({{{"key", "filament_density"}, {"value", "1.73"}, {"index", 0}}}), error));
    CHECK(service.state()["filament"]["dirty"] == true);
    CHECK(service.full_config().option<ConfigOptionFloats>("filament_density")->get_at(1) == 1.73);
    CHECK_FALSE(service.set_filament_count(1, "", error));
    REQUIRE(service.save_preset("filament", "Custom filament", false, error));
    CHECK(service.state()["filament"]["selected"] == json::array({original, "Custom filament"}));
    CHECK(service.full_config().option<ConfigOptionFloats>("filament_density")->get_at(1) == 1.73);
}

TEST_CASE("Rename preserves user settings after restart and refuses stale or occupied names", "[PresetService]")
{
    DataDir dir;
    std::string error;
    {
        Web::PresetService service;
        load(service);
        auto system = service.state()["print"]["selected"].get<std::string>();
        REQUIRE(service.edit_config("print", json::array({{{"key", "wall_loops"}, {"value", "7"}}}), error));
        REQUIRE(service.save_preset("print", "Seven", false, error));
        CHECK_FALSE(service.save_preset("print", system, false, error, "Seven"));
        CHECK_FALSE(service.save_preset("print", "Walls", false, error, "Other"));
        const bool renamed = service.save_preset("print", "Walls", false, error, "Seven");
        INFO(error);
        REQUIRE(renamed);
    }
    Web::PresetService restarted;
    load(restarted);
    CHECK(restarted.state()["print"]["selected"] == "Walls");
    CHECK_FALSE(contains(names(restarted.state()["print"]["presets"]), "Seven"));
    CHECK(restarted.full_config().opt_int("wall_loops") == 7);
}

TEST_CASE("User preset archives round trip and never replace existing profiles", "[presets]")
{
    std::string bytes, error;
    {
        DataDir dir;
        Web::PresetService service;
        load(service);
        REQUIRE(service.save_preset("print", "Travel preset", true, error));
        REQUIRE(service.save_preset("print", "Z second", true, error));
        bytes = service.export_bundle();
    }
    DataDir dir;
    Web::PresetService service;
    load(service);
    CHECK_THROWS(service.import_bundle("PKbroken"));
    CHECK_THROWS(service.import_bundle("{}"));
    REQUIRE(service.save_preset("print", "Travel preset", true, error));
    const auto counts = service.import_bundle(bytes);
    CHECK(counts["imported"] == 1);
    CHECK(counts["skipped"] == 1);
    CHECK(contains(names(service.state()["print"]["presets"]), "Z second"));
    CHECK(contains(names(service.state()["print"]["presets"]), "Travel preset"));
    CHECK(service.import_bundle(bytes)["skipped"] == 2);
}

TEST_CASE("Desktop preset import extracts the bed artwork from a Web archive", "[PresetService][BedAsset]")
{
    const std::string svg = R"(<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><circle r="4"/></svg>)";
    std::string archive;
    {
        DataDir source;
        Web::PresetService web;
        load(web);
        const auto texture = Web::store_bed_asset("svg", svg);
        std::string error;
        INFO(error);
        REQUIRE(web.edit_config("printer", json::array({{{"key", "bed_custom_texture"}, {"value", texture}}}), error));
        REQUIRE(web.save_preset("printer", "Portable printer", false, error));
        archive = web.export_bundle();
    }
    DataDir destination;
    {
        Web::PresetService web;
        load(web);
    }
    const auto file = destination.path / "export.zip";
    save_string_file(file, archive);
    AppConfig config;
    PresetBundle desktop;
    desktop.setup_directories();
    const auto rule = ForwardCompatibilitySubstitutionRule::EnableSystemSilent;
    std::string errors;
    desktop.load_presets(config, rule, PresetBundle::PresetPreferences(), &errors);
    std::vector<std::string> files{file.string()};
    desktop.import_presets(files, [](const std::string&) { return 0; }, rule, config);
    REQUIRE_FALSE(files.empty());
    const auto& printers = desktop.printers.get_presets();
    const auto preset = std::find_if(printers.begin(), printers.end(), [](const Preset& item) {
        return get_preset_bare_name(item.name) == "Portable printer";
    });
    REQUIRE(preset != printers.end());
    std::string restored;
    load_string_file(boost::filesystem::path(preset->config.opt_string("bed_custom_texture")), restored);
    CHECK(restored == svg);
}
