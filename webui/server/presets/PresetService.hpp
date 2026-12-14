#pragma once

#include <nlohmann/json.hpp>

#include <atomic>
#include <cstdint>
#include <memory>
#include <mutex>
#include <string>
#include <vector>

namespace Slic3r {

class AppConfig;
class DynamicPrintConfig;
class PresetBundle;

namespace Web {

class EventBus;
class HttpServer;

// The printer, process and filament presets of the data directory, and which of them are selected, as
// the desktop app's sidebar shows them. Like the desktop app, it keeps its settings in an AppConfig
// (OrcaSlicer.conf in the data directory): which printer models are installed, and the selection.
//
// A printer model is installed by enabling some of its variants (nozzle sizes), as the desktop's setup
// wizard does; its vendor's profiles are then copied from the resources into data_dir()/system and
// loaded. A data directory that has no printer yet gets the generic printers of the default bundle.
//
// Every method may be called from any thread.
class PresetService
{
public:
    explicit PresetService(EventBus* events = nullptr);
    ~PresetService();
    PresetService(const PresetService&)            = delete;
    PresetService& operator=(const PresetService&) = delete;

    // Reads the app config, installs the vendors it enables and loads the presets. Call once, after
    // the data and resources directories are set.
    bool load(std::string& error);

    // {"printer"|"print": {"selected", "dirty", "presets"}, "filament": {"selected": [per slot],
    // "colors": [per slot], "dirty", "presets"}, "bed": {"area", "height", "exclude"}}. The lists are
    // those the desktop's combo boxes offer: visible presets, and of processes and filaments the
    // compatible ones. The printer also has what the sidebar's printer card shows: "model" {"vendor",
    // "id", "name", "cover"} (null for a printer of no known model), the "variant" selected and the
    // "variants" of its model, and its "nozzle_type".
    nlohmann::json state() const;

    // type is "printer", "print" or "filament"; slot names the filament slot. Selecting a printer
    // re-selects the process and filaments if they are not compatible with it.
    bool select(const std::string& type, const std::string& name, size_t slot, std::string& error);

    // Switches to the printer preset of the selected printer's model with this variant (nozzle), as the
    // sidebar's variant box does. Keeps the selection when it already has this variant.
    bool select_variant(const std::string& variant, std::string& error);

    // The settings of the edited preset of `type` ("print" or "printer"): {"type", "preset", "values":
    // {key: serialized value}, "modified": [keys that differ from the saved preset]}.
    bool edited_config(const std::string& type, nlohmann::json& out, std::string& error) const;
    // Changes settings of the edited preset, as the desktop's settings tabs do: [{"key", "value", "index"?}],
    // each value serialized as in a preset file; "index" changes one element of a vector setting. All or
    // none of the changes are made. The preset is then dirty until it is saved or another is selected.
    bool edit_config(const std::string& type, const nlohmann::json& changes, std::string& error);

    // The picture of a printer model that the profiles ship (<model>_cover.png), or "".
    std::string cover_path(const std::string& vendor, const std::string& model) const;

    // Every vendor the resources ship, with its printer models and their variants, and which variants
    // are installed: {"vendors": [{"id", "name", "models": [{"id", "name", "family", "variants",
    // "installed"}]}]}.
    nlohmann::json catalog() const;

    // Installs exactly `variants` of a printer model (none uninstalls it), then reloads the presets.
    // When it installs some, the model's printer is selected.
    bool set_installed_variants(const std::string& vendor, const std::string& model, const std::vector<std::string>& variants,
                                std::string& error);

    // The config to slice with: the selected presets merged.
    DynamicPrintConfig full_config() const;
    // Counts the changes of the selection and of the installed printers, so that a slice can tell
    // whether it was made with the presets selected now.
    uint64_t generation() const { return m_generation.load(); }

    // GET /api/v1/presets, POST /api/v1/presets/select, GET /api/v1/printers/catalog,
    // PUT /api/v1/printers/catalog/{vendor}/{model}, POST /api/v1/presets/variant,
    // GET|PATCH /api/v1/presets/{type}/config, GET /api/v1/printers/cover/{vendor}/{model}.
    void add_routes(HttpServer& server);

private:
    bool           reload(std::string& error);
    void           save_selections();
    const PresetBundle& catalog_bundle() const;
    nlohmann::json state_locked() const;
    nlohmann::json printer_card() const;
    void           changed();

    EventBus*                             m_events;
    std::atomic<uint64_t>                 m_generation{0};
    mutable std::mutex                    m_mutex;
    std::unique_ptr<AppConfig>            m_app_config;
    std::unique_ptr<PresetBundle>         m_bundle;
    mutable std::unique_ptr<PresetBundle> m_catalog; // the vendor profiles of the resources, loaded when first asked for
};

}} // namespace Slic3r::Web
