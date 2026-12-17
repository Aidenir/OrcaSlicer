// What a Centauri Carbon 2 needs changed in sliced G-code.

#include "slicing/CentauriGcode.hpp"
#include "presets/CentauriCarbon2.hpp"

#include "libslic3r/Config.hpp"

#include <boost/nowide/fstream.hpp>

#include <ios>
#include <stdexcept>
#include <string>
#include <utility>
#include <vector>

namespace Slic3r { namespace Web {

void keep_print_speed(const ConfigBase& config, const std::string& gcode_path)
{
    const auto* model = config.option<ConfigOptionString>("printer_model");
    if (model == nullptr || model->value != CENTAURI_CARBON_2)
        return;

    boost::nowide::fstream file(gcode_path, std::ios::in | std::ios::out | std::ios::binary);
    if (!file)
        throw std::runtime_error("Cannot open the G-code.");

    // WipeTower2 writes the reset straight after one of these lines, which tells it from a user's own.
    std::vector<std::streamoff> resets;
    std::string                 line, previous, before_previous;
    std::streamoff              offset = 0;
    while (std::getline(file, line)) {
        const std::streamoff next = offset + std::streamoff(line.size()) + 1;
        if (!line.empty() && line.back() == '\r')
            line.pop_back();
        const bool priming = before_previous == "; CP PRIMING START" && previous == ";--------------------";
        if (line == "M220 S100" && (previous == "; WIPE_TOWER_START" || previous == "; CP TOOLCHANGE START" || priming))
            resets.push_back(offset);
        offset = next;
        // Fan speed-up may move a fan command in front of the reset.
        if (line.rfind("M106", 0) == 0 || line.rfind("M107", 0) == 0)
            continue;
        before_previous = std::move(previous);
        previous        = std::move(line);
    }

    file.clear();
    for (const std::streamoff reset : resets)
        file.seekp(reset).put(';'); // "M220 S100" becomes the comment ";220 S100"
    file.close();
    if (!file)
        throw std::runtime_error("Cannot save the G-code.");
}

}} // namespace Slic3r::Web
