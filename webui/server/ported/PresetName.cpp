// Ported from src/slic3r/GUI/SavePresetDialog.cpp
//
// check_preset_name(), without the GUI: instead of a translated wxString it returns which message
// applies, so that the client shows it in the user's language, and the message in English.

#include "presets/PresetName.hpp"

#include "libslic3r/Preset.hpp"
#include "libslic3r/PresetBundle.hpp"

#include <boost/algorithm/string/case_conv.hpp>
#include <boost/format.hpp>

#include <algorithm>
#include <set>
#include <string>

namespace Slic3r { namespace Web {

namespace {

PresetNameCheck invalid(const char* reason, std::string message)
{
    return {PresetNameCheck::Status::Invalid, reason, std::move(message)};
}

} // namespace

PresetNameCheck check_preset_name(const PresetCollection& presets, const std::string& name)
{
    static const char* unusable_symbols = "<>[]:/\\|?*\"";
    if (name.find_first_of(unusable_symbols) != std::string::npos)
        return invalid("illegal_characters", std::string("Name is invalid;\nillegal characters: ") + unusable_symbols);

    if (name.find(PresetCollection::get_suffix_modified()) != std::string::npos)
        return invalid("illegal_suffix", "Name is invalid;\nillegal suffix:\n\t" + PresetCollection::get_suffix_modified());

    if (name == "Default Setting" || name == PresetBundle::ORCA_DEFAULT_FILAMENT_PLACEHOLDER || name == "Default Printer")
        return invalid("unavailable", "Name is unavailable.");

    const Preset* existing = presets.find_preset(name, false);
    if (existing && !existing->can_overwrite())
        return invalid("system_overwrite", "Overwriting a system profile is not allowed.");

    if (existing && name != presets.get_selected_preset_name()) {
        const bool compatible = existing->is_compatible;
        std::string message = (boost::format(compatible ? "Preset \"%1%\" already exists." :
                                                          "Preset \"%1%\" already exists and is incompatible with the current printer.") %
                               name)
                                  .str();
        message += "\nPlease note that saving will overwrite the current preset.";
        return {PresetNameCheck::Status::Warning, compatible ? "exists" : "exists_incompatible", std::move(message)};
    }

    if (name.empty())
        return invalid("empty", "The name field is not allowed to be empty.");

    // Control characters (ASCII 0-31 and DEL) can come in through copy and paste, mostly tabs and line feeds.
    if (std::any_of(name.begin(), name.end(), [](unsigned char c) { return c < 0x20 || c == 0x7F; }))
        return invalid("control_characters", "Name is invalid;\ncontrol characters are not allowed.");

    // Windows reserved device names, case-insensitive. "CON.foo.json" is reserved too, so only the part
    // before the first dot counts. Windows 11 relaxed this, but earlier versions still refuse these names.
    {
        std::string base = name.substr(0, name.find('.'));
        while (!base.empty() && base.back() == ' ')
            base.pop_back();
        boost::to_upper(base);

        static const std::set<std::string> reserved = {
            "CON",  "PRN",  "AUX",  "NUL",
            "COM0", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9",
            "LPT0", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9"};
        if (reserved.count(base) > 0)
            return invalid("reserved", "The name is a reserved system name.");
    }

    // Keeps "<name>.json.<pid>.<n>.tmp" within the Linux 255-byte file name limit and, with the data
    // folder path, the Windows 260 UTF-16 unit path limit.
    size_t utf16_units = 0;
    for (unsigned char c : name)
        if ((c & 0xC0) != 0x80)
            utf16_units += c >= 0xF0 ? 2 : 1; // a 4-byte UTF-8 character is a UTF-16 surrogate pair
    if (name.size() > 230 || utf16_units > 150)
        return invalid("too_long", "The name is too long.");

    if (name.front() == ' ')
        return invalid("leading_space", "The name is not allowed to start with a space.");

    if (name.back() == ' ')
        return invalid("trailing_space", "The name is not allowed to end with a space.");

    if (presets.get_preset_name_by_alias(name) != name)
        return invalid("alias", "The name cannot be the same as a preset alias name.");

    return {};
}

}} // namespace Slic3r::Web
