#pragma once

#include <string>

namespace Slic3r {

class PresetCollection;

namespace Web {

// Whether a name may be given to a preset saved in `presets`, as the desktop's save dialog tells:
// a valid name, one that may be used but overwrites another preset (a warning), or an invalid one.
// Implemented in ported/PresetName.cpp.
struct PresetNameCheck
{
    enum class Status { Valid, Warning, Invalid };
    Status      status = Status::Valid;
    // Which of the dialog's messages applies, for the client to show it translated; empty when valid:
    // illegal_characters, illegal_suffix, unavailable, system_overwrite, exists, exists_incompatible,
    // empty, control_characters, reserved, too_long, leading_space, trailing_space, alias.
    std::string reason;
    // The message in English, as the desktop's dialog shows it untranslated.
    std::string message;
};

PresetNameCheck check_preset_name(const PresetCollection& presets, const std::string& name);

}} // namespace Slic3r::Web
