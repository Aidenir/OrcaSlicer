// toolpath_dump: writes the toolpaths of a G-code file, or of a mesh sliced with the default
// settings, in the toolpath wire format (webui/protocol/binary.md), for the libvgcode demo page
// (webui/wasm/vgcode) and for tests.
//
// Usage: toolpath_dump [--config FILE]... [--gcode FILE] INPUT OUTPUT
//   INPUT    a G-code file (.gcode, .gco, .g), read as the desktop's G-code preview reads it; or a
//            mesh (.stl, .obj, .drc, .3mf: its objects only), centred on the bed and sliced
//   --config settings applied over the defaults when slicing (.ini or .json; may repeat)
//   --gcode  where to keep the G-code of a slice

// libslic3r references nanosvg's header-only implementation; each executable provides it once.
#define NANOSVG_IMPLEMENTATION
#include "nanosvg/nanosvg.h"
#define NANOSVGRAST_IMPLEMENTATION
#include "nanosvg/nanosvgrast.h"

#include "ToolpathExport.hpp"

#include "libslic3r/BoundingBox.hpp"
#include "libslic3r/Config.hpp"
#include "libslic3r/GCode/GCodeProcessor.hpp"
#include "libslic3r/Model.hpp"
#include "libslic3r/Print.hpp"
#include "libslic3r/PrintBase.hpp"
#include "libslic3r/PrintConfig.hpp"

#include <boost/algorithm/string/predicate.hpp>
#include <boost/filesystem/operations.hpp>
#include <boost/filesystem/path.hpp>
#include <boost/nowide/fstream.hpp>

#include <chrono>
#include <cstdint>
#include <cstdlib>
#include <exception>
#include <iostream>
#include <stdexcept>
#include <string>
#include <vector>

using namespace Slic3r;

namespace {

bool is_gcode(const std::string& path)
{
    return boost::iends_with(path, ".gcode") || boost::iends_with(path, ".gco") || boost::iends_with(path, ".g");
}

// GCodeProcessorResult can be neither copied nor moved, so the functions below fill one in.
void process_gcode(const std::string& path, GCodeProcessorResult& result, std::vector<std::string>& colors)
{
    // as Plater::load_gcode does
    GCodeProcessor processor;
    processor.init_filament_maps_and_nozzle_type_when_import_only_gcode();
    processor.process_file(path);
    result = processor.extract_result();
    colors = result.extruder_colors;
}

void slice(const std::string& path, const std::vector<std::string>& config_files, const std::string& gcode_path,
           GCodeProcessorResult& result, std::vector<std::string>& colors)
{
    DynamicPrintConfig config = DynamicPrintConfig::full_print_config();
    // The defaults address the extruder relatively without resetting it at each layer, which
    // Print::validate() refuses; the printer profiles reset it as this does.
    config.set_key_value("layer_change_gcode", new ConfigOptionString("G92 E0"));
    for (const std::string& file : config_files) {
        DynamicPrintConfig loaded;
        loaded.load(file, ForwardCompatibilitySubstitutionRule::Enable);
        config.apply(loaded);
    }

    Model model = Model::read_from_file(path, nullptr, nullptr, LoadStrategy::AddDefaultInstances);
    if (model.objects.empty())
        throw std::runtime_error(path + " has no objects");
    for (ModelObject* object : model.objects)
        object->ensure_on_bed();
    const BoundingBoxf bed(config.option<ConfigOptionPoints>("printable_area")->values);
    model.center_instances_around_point(bed.center());

    Print print;
    print.apply(model, config);
    const StringObjectException error = print.validate();
    if (!error.string.empty())
        throw std::runtime_error(error.string);
    print.set_status_silent();
    print.process();
    print.export_gcode(gcode_path, &result, nullptr);
    colors = config.option<ConfigOptionStrings>("filament_colour")->values;
}

int usage(int status)
{
    (status == EXIT_SUCCESS ? std::cout : std::cerr)
        << "Usage: toolpath_dump [--config FILE]... [--gcode FILE] INPUT OUTPUT\n"
           "Writes the toolpaths of a G-code file, or of a mesh sliced with the default settings, for the web viewer.\n";
    return status;
}

} // namespace

int main(int argc, char** argv)
{
    std::vector<std::string> config_files, positional;
    std::string gcode_path;
    for (int i = 1; i < argc; ++i) {
        const std::string arg = argv[i];
        if (arg == "-h" || arg == "--help")
            return usage(EXIT_SUCCESS);
        if (arg == "--config" && i + 1 < argc)
            config_files.emplace_back(argv[++i]);
        else if (arg == "--gcode" && i + 1 < argc)
            gcode_path = argv[++i];
        else if (!arg.empty() && arg[0] != '-')
            positional.push_back(arg);
        else
            return usage(EXIT_FAILURE);
    }
    if (positional.size() != 2)
        return usage(EXIT_FAILURE);
    const std::string& input = positional[0];
    const std::string& output = positional[1];

    try {
        const auto start = std::chrono::steady_clock::now();
        std::vector<std::string> colors;
        GCodeProcessorResult result;
        if (is_gcode(input)) {
            process_gcode(input, result, colors);
        } else {
            const bool keep = !gcode_path.empty();
            if (!keep)
                gcode_path = (boost::filesystem::temp_directory_path() / boost::filesystem::unique_path("toolpath_dump-%%%%%%%%.gcode")).string();
            try {
                slice(input, config_files, gcode_path, result, colors);
            } catch (...) {
                if (!keep)
                    boost::filesystem::remove(gcode_path);
                throw;
            }
            if (!keep)
                boost::filesystem::remove(gcode_path);
        }
        const std::vector<uint8_t> bytes = Web::export_toolpaths(result, colors);
        boost::nowide::ofstream out(output, std::ios::binary);
        out.write(reinterpret_cast<const char*>(bytes.data()), static_cast<std::streamsize>(bytes.size()));
        if (!out.flush())
            throw std::runtime_error("cannot write " + output);
        const double seconds = std::chrono::duration<double>(std::chrono::steady_clock::now() - start).count();
        std::cout << "toolpath_dump: " << result.moves.size() << " moves, " << bytes.size() << " bytes in " << seconds << " s" << std::endl;
    } catch (const std::exception& ex) {
        std::cerr << "toolpath_dump: " << ex.what() << std::endl;
        return EXIT_FAILURE;
    }
    return EXIT_SUCCESS;
}
