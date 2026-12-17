#pragma once

#include <string>
#include <vector>

namespace Slic3r {
class PresetBundle;

namespace Web {
// Track slot changes for all printers, with Elegoo-specific overrides on the Centauri Carbon 2.
class CentauriFlush
{
public:
    // Forgets what the volumes are for: a newly loaded project keeps any that are not the created ones.
    void forget() { *this = {}; }
    // To be called after every change of the bundle's selections.
    void refresh(PresetBundle& bundle, bool auto_calculate);

    std::vector<double> calculate(const PresetBundle& bundle) const;

private:
    // What the project's volumes are for.
    std::string              m_printer;
    std::vector<std::string> m_slots;
    bool                     m_centauri = false;
};
}
}
