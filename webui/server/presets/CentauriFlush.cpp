// ElegooSlicer's flush settings for the Centauri Carbon 2.

#include "presets/CentauriFlush.hpp"
#include "presets/FlushVolumes.hpp"
#include "presets/CentauriCarbon2.hpp"

#include "libslic3r/PresetBundle.hpp"
#include "libslic3r/PrintConfig.hpp"
#include "slic3r/Utils/ColorSpaceConvert.hpp"

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <limits>
#include <optional>
#include <string>
#include <utility>
#include <vector>

namespace Slic3r { namespace Web {

namespace {

// ElegooSlicer resources/profiles/Elegoo/flush/flush_volumes.json and its StandardColorMatcher: colours are
// matched to the nearest of Elegoo's standard ones before the table is read.
std::optional<int> centauri_flush_override(const Rgba& from, const Rgba& to)
{
    static const uint32_t palette[] = {0xFFFFFF, 0xFFF242, 0xDBF47A, 0x09CC3A, 0x077747, 0x0B6283, 0x0BE2A0, 0x74D9F3,
                                       0x48A7FA, 0x2850DF, 0x433089, 0xA03BF7, 0xF32FF8, 0xD4B1DD, 0xF95D77, 0xF72221,
                                       0x7C4C00, 0xF88D36, 0xFCEBD7, 0xD2C5A3, 0xAF7832, 0x898989, 0xBCBCBC, 0x000000};
    static const struct { uint32_t from, to; int volume; } overrides[] = {
        {0xFFF242, 0xFFFFFF, 900}, {0x000000, 0xFFF242, 900}, {0x000000, 0xFFFFFF, 900},
        {0x000000, 0xF32FF8, 900}, {0x000000, 0x09CC3A, 810},
    };
    auto standard = [](const Rgba& colour) {
        float l, a, b;
        RGB2Lab(colour.r / 255.f, colour.g / 255.f, colour.b / 255.f, &l, &a, &b);
        uint32_t best          = palette[0];
        float    best_distance = std::numeric_limits<float>::max();
        for (uint32_t entry : palette) {
            float el, ea, eb;
            RGB2Lab((entry >> 16) / 255.f, ((entry >> 8) & 0xFF) / 255.f, (entry & 0xFF) / 255.f, &el, &ea, &eb);
            const float distance = DeltaE00(l, a, b, el, ea, eb);
            if (distance < best_distance) {
                best          = entry;
                best_distance = distance;
            }
        }
        return best;
    };
    const uint32_t standard_from = standard(from), standard_to = standard(to);
    for (const auto& entry : overrides)
        if (entry.from == standard_from && entry.to == standard_to)
            return entry.volume;
    return std::nullopt;
}

constexpr double MULTIPLIER = 1.0; // ElegooSlicer's

// The volume and multiplier a project is created with.
constexpr double CREATED_VOLUME = 280., CREATED_MULTIPLIER = 0.3;

double created_volume(size_t i, size_t filaments) { return i % filaments == i / filaments % filaments ? 0. : CREATED_VOLUME; }

bool is_untouched(const PresetBundle& bundle)
{
    const auto& matrix      = bundle.project_config.option<ConfigOptionFloats>("flush_volumes_matrix")->values;
    const auto& multipliers = bundle.project_config.option<ConfigOptionFloats>("flush_multiplier")->values;
    if (!std::all_of(multipliers.begin(), multipliers.end(), [](double m) { return std::abs(m - CREATED_MULTIPLIER) < 1e-6; }))
        return false;
    for (size_t i = 0; i < matrix.size(); ++i)
        if (matrix[i] != created_volume(i, bundle.filament_presets.size()))
            return false;
    return true;
}

// Puts back what a project is created with, when leaving the Centauri Carbon 2.
void reset(PresetBundle& bundle)
{
    auto& multipliers = bundle.project_config.option<ConfigOptionFloats>("flush_multiplier")->values;
    std::fill(multipliers.begin(), multipliers.end(), CREATED_MULTIPLIER);
    auto& matrix = bundle.project_config.option<ConfigOptionFloats>("flush_volumes_matrix")->values;
    for (size_t i = 0; i < matrix.size(); ++i)
        matrix[i] = created_volume(i, bundle.filament_presets.size());
}

} // namespace

void CentauriFlush::refresh(PresetBundle& bundle, bool auto_calculate)
{
    const auto* model    = bundle.printers.get_edited_preset().config.option<ConfigOptionString>("printer_model");
    const bool  centauri = model != nullptr && model->value == CENTAURI_CARBON_2;
    const std::string printer = bundle.printers.get_edited_preset().name;

    std::vector<std::string> slots;
    for (size_t slot = 0; slot < bundle.filament_presets.size(); ++slot) {
        std::string key = bundle.filament_presets[slot] + (is_support_filament(bundle, slot) ? "|support" : "");
        for (const std::string& colour : slot_colours(bundle, slot))
            key += "|" + colour;
        slots.push_back(std::move(key));
    }

    if (auto_calculate && centauri && (!m_printer.empty() || is_untouched(bundle))) {
        const bool new_printer = printer != m_printer;
        // There is no editor for the multiplier, so it follows the printer.
        if (new_printer) {
            auto& multipliers = bundle.project_config.option<ConfigOptionFloats>("flush_multiplier")->values;
            std::fill(multipliers.begin(), multipliers.end(), MULTIPLIER);
        }
        std::vector<bool> changed(slots.size());
        for (size_t slot = 0; slot < slots.size(); ++slot)
            changed[slot] = new_printer || slot >= m_slots.size() || slots[slot] != m_slots[slot];
        if (std::find(changed.begin(), changed.end(), true) != changed.end())
            auto_calc_flushing_volumes_internal(bundle, changed, {centauri_flush_override});
    } else if (auto_calculate && !centauri && m_centauri)
        reset(bundle);

    m_printer  = printer;
    m_slots    = std::move(slots);
    m_centauri = centauri;
}

}} // namespace Slic3r::Web
