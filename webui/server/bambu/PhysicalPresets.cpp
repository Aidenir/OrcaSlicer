#include "PrinterRegistry.hpp"
#include "libslic3r/Config.hpp"
#include "libslic3r/Preset.hpp"
#include "libslic3r/PrintConfig.hpp"

#include <charconv>
#include <filesystem>
#include <nlohmann/json.hpp>
#include <string>
#include <system_error>

namespace Slic3r { namespace Web {

// Import only operator-installed desktop presets. A browser selects a preset
// by name and cannot override its host while retaining the stored API key.
nlohmann::json PrinterRegistry::physical_presets() const
{
    namespace fs = std::filesystem;
    PhysicalPrinterCollection printers(PhysicalPrinter::printer_options());
    PresetsConfigSubstitutions substitutions;
    const auto root = m_root.parent_path();
    printers.load_printers(root.u8string(), "physical_printer", substitutions, ForwardCompatibilitySubstitutionRule::Disable);
    auto result = nlohmann::json::object();
    for (const auto& printer : printers) {
        const auto& config = printer.config;
        if (config.opt_enum<PrintHostType>("host_type") != htMoonraker)
            continue;
        auto host = config.opt_string("print_host");
        const bool https = host.rfind("https://", 0) == 0;
        if (https || host.rfind("http://", 0) == 0)
            host.erase(0, https ? 8 : 7);
        if (!host.empty() && host.back() == '/')
            host.pop_back();
        int port = https ? 443 : 80;
        if (const auto colon = host.find(':'); colon != std::string::npos) {
            const auto* end = host.data() + host.size();
            auto parsed = std::from_chars(host.data() + colon + 1, end, port);
            if (parsed.ec != std::errc{} || parsed.ptr != end || port <= 0 || port > 65535)
                continue;
            host.resize(colon);
        }
        auto ca = fs::u8path(config.opt_string("printhost_cafile"));
        if (!ca.empty()) {
            if (!https || ca.has_parent_path() || ca.has_root_path())
                continue;
            ca = root / "physical_printer" / ca;
            if (!fs::is_regular_file(ca) || fs::is_symlink(ca))
                continue;
        }
        result[printer.name] = {{"name", printer.name}, {"transport", "moonraker"}, {"model_id", ""}, {"serial", ""},
                                {"ip", host}, {"port", port}, {"access_code", config.opt_string("printhost_apikey")},
                                {"https", https}, {"moon_ca", ca.u8string()}};
    }
    return result;
}
}} // namespace Slic3r::Web
