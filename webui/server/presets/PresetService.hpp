#pragma once

#include "CentauriFlush.hpp"
#include <nlohmann/json.hpp>

#include <atomic>
#include <functional>
#include <cstdint>
#include <memory>
#include <map>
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
// The process, filament and printer presets can be edited, then saved, saved as user presets, or discarded, as
// in the desktop's settings tabs; user presets can be deleted.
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

    // What becomes of the unsaved changes of the edited preset when another is selected, as the
    // desktop's "Transfer or discard changes" dialog asks: Refuse keeps the selection and reports the
    // changed settings, so that the caller can ask; Transfer applies them to the newly selected preset,
    // which the desktop offers for processes only.
    enum class Unsaved { Refuse, Discard, Transfer };

    // type is "printer", "print" or "filament"; slot names the filament slot. Selecting a printer
    // re-selects the process and filaments if they are not compatible with it. When the edited preset
    // of the type has unsaved changes and `unsaved` is Refuse, nothing is selected and `modified` (if
    // given) lists the changed settings.
    bool select(const std::string& type,
                const std::string& name,
                size_t             slot,
                std::string&       error,
                Unsaved            unsaved  = Unsaved::Refuse,
                std::vector<std::string>* modified = nullptr);

    // Sets how many filaments the project uses, as the sidebar's add and remove filament buttons do
    // (PresetBundle::set_num_filaments): a new slot copies the last one's preset and gets `colour`
    // ("#RRGGBB") when given.
    bool set_filament_count(size_t count, const std::string& colour, std::string& error);

    // Switches to the printer preset of the selected printer's model with this variant (nozzle), as the
    // sidebar's variant box does. Keeps the selection when it already has this variant. Unsaved changes
    // of the printer are handled as by select(), but cannot be transferred.
    bool select_variant(const std::string&        variant,
                        std::string&              error,
                        Unsaved                   unsaved  = Unsaved::Refuse,
                        std::vector<std::string>* modified = nullptr);

    // The settings of the edited preset of `type` ("print", "filament" or "printer"): {"type", "preset", "values":
    // {key: serialized value}, "modified": [keys that differ from the saved preset]}.
    bool edited_config(const std::string& type, nlohmann::json& out, std::string& error) const;
    // Changes settings of the edited preset, as the desktop's settings tabs do: [{"key", "value", "index"?}],
    // each value serialized as in a preset file; "index" changes one element of a vector setting. All or
    // none of the changes are made. The preset is then dirty until it is saved or another is selected.
    bool edit_config(const std::string& type, const nlohmann::json& changes, std::string& error,
                     const nlohmann::json& request = nlohmann::json::object(), nlohmann::json* question = nullptr);

    // Whether `name` may be given to the edited preset of `type` ("print", "filament" or "printer") when it is
    // saved, as the desktop's save dialog tells: {"status": "valid"|"warning"|"invalid", "reason",
    // "message"} (see PresetNameCheck).
    bool check_name(const std::string& type, const std::string& name, nlohmann::json& out, std::string& error) const;
    // Saves the edited preset of `type`, as the desktop's save button does: under `name`, or with an
    // empty name over the selected preset, which only a user preset allows. A new name makes a user
    // preset inheriting from the selected one (none with `detach`) and selects it; the name of another
    // user preset overwrites that one. The preset is no longer dirty.
    std::string export_bundle();
    nlohmann::json import_bundle(const std::string& bytes);
    bool save_preset(const std::string& type, const std::string& name, bool detach, std::string& error, const std::string& rename_from = {});
    // Drops the unsaved changes of the edited preset of `type`.
    bool discard_changes(const std::string& type, std::string& error);
    // Deletes the selected preset of `type`, which must be the user preset `name`, and selects its
    // parent or the next preset, as the desktop's delete button does. A preset that others inherit,
    // or a printer that has user presets made for it alone, is not deleted; `blocking` (if given) then
    // lists those presets, and `reason` is "inherited" or "attached".
    bool delete_preset(const std::string&        type,
                       const std::string&        name,
                       std::string&              error,
                       std::vector<std::string>* blocking = nullptr,
                       std::string*              reason   = nullptr);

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
    // The desktop's export config omits the physical printer's connection settings.
    DynamicPrintConfig export_config(std::string& printer_type) const;
    void local_toggles(DynamicPrintConfig config, nlohmann::json& result) const;
    // Counts the changes of the selection and of the installed printers, so that a slice can tell
    // whether it was made with the presets selected now.
    uint64_t generation() const { return m_generation.load(); }

    // GET /api/v1/presets, POST /api/v1/presets/select, GET /api/v1/printers/catalog,
    // PUT /api/v1/printers/catalog/{vendor}/{model}, POST /api/v1/presets/variant,
    // GET|PATCH /api/v1/presets/{type}/config, POST /api/v1/presets/{type}/check-name,
    // POST /api/v1/presets/{type}/save, POST /api/v1/presets/{type}/discard,
    // POST /api/v1/presets/{type}/delete, GET /api/v1/printers/cover/{vendor}/{model}.
    void add_routes(HttpServer& server);

    // Projects share the installed library, but each has its own selected and edited presets.
    void track(const std::string& id, const std::string& source = {}, nlohmann::json saved = nullptr);
    std::vector<std::string> project_surfaces(const std::string& id);
    void import_project_settings(const std::string& id, const DynamicPrintConfig& source, bool complete = false);
    nlohmann::json remove_last_filament(const std::string& id, int slot, int replacement, nlohmann::json& previous);
    void restore_workspace(const std::string& id, const nlohmann::json& data);
    std::function<void(const std::string&, nlohmann::json)> on_edit;
    void forget(const std::string& id);
    nlohmann::json workspace(const std::string& id) const;
    uint64_t generation(const std::string& id) const;
    DynamicPrintConfig project_config(const std::string& id, std::string* printer_type = nullptr);
    nlohmann::json project_state(const std::string& id);

private:
    bool used_elsewhere(const std::string& type, const std::string& name) const;
    nlohmann::json capture() const;
    void activate(const std::string& id);
    void restore(const nlohmann::json& data);
    struct Workspace {
        nlohmann::json data;
        uint64_t version = 0;
    };
    std::map<std::string, Workspace> m_workspaces;
    std::string m_active;
    nlohmann::json m_slot_changes;
    bool           reload(std::string& error);
    void           save_selections();
    void           select_surface();
    void           export_selections();
    const PresetBundle& catalog_bundle() const;
    nlohmann::json state_locked() const;
    nlohmann::json printer_card() const;
    void           sync_filament_slot();
    void           changed();

    EventBus*                             m_events;
    size_t m_filament_slot = 0;
    CentauriFlush m_flush;
    std::atomic<uint64_t>                 m_generation{0};
    mutable std::recursive_mutex          m_mutex;
    std::unique_ptr<AppConfig>            m_app_config;
    std::unique_ptr<PresetBundle>         m_bundle;
    mutable std::unique_ptr<PresetBundle> m_catalog; // the vendor profiles of the resources, loaded when first asked for
};

}} // namespace Slic3r::Web
