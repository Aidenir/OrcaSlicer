#include "PresetService.hpp"

#include "ConfigManipulation.hpp"
#include "InstalledVendors.hpp"
#include "PresetName.hpp"
#include "PresetArchive.hpp"
#include "events/EventBus.hpp"
#include "http/HttpServer.hpp"

#include "libslic3r/AppConfig.hpp"
#include "libslic3r/Config.hpp"
#include "libslic3r/Point.hpp"
#include "libslic3r/FilamentMixer.hpp"
#include "libslic3r/FlushVolCalc.hpp"
#include "libslic3r/Preset.hpp"
#include "libslic3r/PresetBundle.hpp"
#include "libslic3r/PrintConfig.hpp"
#include "libslic3r/Thread.hpp"
#include "libslic3r/Utils.hpp"
#include "libslic3r/libslic3r.h"

#include <boost/filesystem/operations.hpp>
#include <boost/filesystem/path.hpp>
#include <boost/log/trivial.hpp>

#include <algorithm>
#include <condition_variable>
#include <deque>
#include <exception>
#include <functional>
#include <future>
#include <iomanip>
#include <map>
#include <memory>
#include <stdexcept>
#include <mutex>
#include <sstream>
#include <string>
#include <thread>
#include <utility>
#include <vector>

namespace Slic3r { namespace Web {

using nlohmann::json;

namespace {

const ForwardCompatibilitySubstitutionRule SUBSTITUTION_RULE = ForwardCompatibilitySubstitutionRule::EnableSystemSilent;

// The printer a first start selects (see load()).
const char* const FIRST_START_PRINTER = "MyKlipper 0.4 nozzle";

// AppConfig::save() refuses to run on any thread but the one save_main_thread_id() named: the
// desktop's UI thread. The server has no UI thread and handles requests on many, so its saves run
// on this one thread, which names itself the main thread. Nothing else in libslic3r asks.
class ConfigThread
{
public:
    static void run(std::function<void()> task)
    {
        static ConfigThread instance;
        std::packaged_task<void()> job(std::move(task));
        std::future<void>          done = job.get_future();
        {
            std::lock_guard lock(instance.m_mutex);
            instance.m_queue.push_back(std::move(job));
        }
        instance.m_wake.notify_one();
        done.get(); // rethrows what the task threw
    }

private:
    ConfigThread()
        : m_thread([this] {
            save_main_thread_id();
            std::unique_lock lock(m_mutex);
            for (;;) {
                m_wake.wait(lock, [this] { return m_stop || !m_queue.empty(); });
                if (m_queue.empty())
                    return;
                std::packaged_task<void()> job = std::move(m_queue.front());
                m_queue.pop_front();
                lock.unlock();
                job();
                lock.lock();
            }
        })
    {}

    ~ConfigThread()
    {
        {
            std::lock_guard lock(m_mutex);
            m_stop = true;
        }
        m_wake.notify_one();
        m_thread.join();
    }

    std::mutex                              m_mutex;
    std::condition_variable                 m_wake;
    std::deque<std::packaged_task<void()>> m_queue;
    bool                                    m_stop = false;
    std::thread                             m_thread; // last: starts once the rest exists
};

const char* kind_of(const Preset& preset)
{
    if (preset.is_default)
        return "default";
    if (preset.is_system)
        return "system";
    if (preset.is_project_embedded)
        return "project";
    return "user";
}

std::string vendor_of(const Preset& preset)
{
    if (preset.type == Preset::TYPE_FILAMENT) {
        if (const auto* vendors = preset.config.option<ConfigOptionStrings>("filament_vendor"); vendors != nullptr && !vendors->values.empty())
            return vendors->values.front();
    }
    return preset.vendor != nullptr ? preset.vendor->name : std::string();
}

// The presets a desktop combo box of this collection offers: the visible ones, and of processes and
// filaments only those compatible with the printer. A default preset only while nothing else is.
json preset_list(const PresetCollection& presets, bool compatible_only)
{
    json list = json::array();
    for (const Preset& preset : presets.get_presets()) {
        if (!preset.is_visible || (compatible_only && !preset.is_compatible))
            continue;
        if (preset.is_default && presets.is_default_suppressed())
            continue;
        list.push_back({{"name", preset.name},
                        {"label", preset.alias.empty() ? preset.name : preset.alias},
                        {"vendor", vendor_of(preset)},
                        {"kind", kind_of(preset)}});
        if (preset.type == Preset::TYPE_FILAMENT) {
            const auto* types = preset.config.option<ConfigOptionStrings>("filament_type");
            if (types && !types->values.empty())
                list.back()["material"] = types->values.front();
            const auto* low = preset.config.option<ConfigOptionInts>("nozzle_temperature_range_low");
            const auto* high = preset.config.option<ConfigOptionInts>("nozzle_temperature_range_high");
            if (types && !types->values.empty() && low && !low->values.empty() && high && !high->values.empty() &&
                !preset.filament_id.empty() && low->values.front() > 0 && high->values.front() >= low->values.front())
                list.back()["tray"] = {{"tray_info_idx", preset.filament_id}, {"setting_id", preset.setting_id},
                                       {"tray_type", types->values.front()}, {"nozzle_temp_min", low->values.front()},
                                       {"nozzle_temp_max", high->values.front()}};
        }
    }
    return list;
}

json points(const ConfigOptionPoints* option)
{
    json out = json::array();
    if (option != nullptr)
        for (const Vec2d& p : option->values)
            out.push_back({p.x(), p.y()});
    return out;
}

bool valid_filament_color(const std::string& color)
{
    return color.size() == 7 && color.front() == '#' && color.find_first_not_of("0123456789abcdefABCDEF", 1) == std::string::npos;
}

std::string filament_color(const PresetCollection& filaments, const std::string& name)
{
    const Preset* preset = filaments.find_preset(name);
    if (preset == nullptr)
        return {};
    const auto* colors = preset->config.option<ConfigOptionStrings>("filament_colour");
    return colors != nullptr && !colors->values.empty() ? colors->values.front() : std::string();
}

// A nozzle diameter as the desktop's variant box writes it: "0.4", "0.25", "1.0".
std::string diameter_string(double diameter)
{
    std::ostringstream stream;
    stream << std::fixed << std::setprecision(2) << diameter;
    std::string s = stream.str();
    s.erase(s.find_last_not_of('0') + 1);
    if (s.back() == '.')
        s += '0';
    return s;
}

const char* const EDITABLE_TYPES = "\"print\", \"filament\" or \"printer\"";

PresetCollection* editable_collection(PresetBundle& bundle, const std::string& type)
{
    if (type == "print")
        return &bundle.prints;
    if (type == "filament")
        return &bundle.filaments;
    if (type == "printer")
        return &bundle.printers;
    return nullptr;
}

const PresetCollection* editable_collection(const PresetBundle& bundle, const std::string& type)
{
    return editable_collection(const_cast<PresetBundle&>(bundle), type);
}

// Whether the edited preset of `presets` may be left for the preset `name`, as the desktop's Tab::select_preset
// asks before it switches (may_discard_current_dirty_preset). Changes of a printer cannot be transferred
// (Tab::can_transfer_changes_to).
bool may_leave_edited(const PresetCollection&   presets,
                      const std::string&        name,
                      PresetService::Unsaved    unsaved,
                      std::string&              error,
                      std::vector<std::string>* modified)
{
    if (!presets.current_is_dirty() || name == presets.get_selected_preset_name())
        return true;
    if (unsaved == PresetService::Unsaved::Refuse) {
        if (modified != nullptr)
            *modified = presets.current_dirty_options();
        error = "Preset \"" + presets.get_edited_preset().name + "\" has unsaved changes.";
        return false;
    }
    if (unsaved == PresetService::Unsaved::Transfer && presets.type() == Preset::TYPE_PRINTER) {
        error = "The changes of a printer preset cannot be transferred to another printer preset.";
        return false;
    }
    return true;
}

// Selects the preset `name` of `presets`, after may_leave_edited() agreed: drops the unsaved changes, or
// with Transfer applies them to the preset selected (Tab::transfer_dirty_options, apply_config_from_cache).
void select_leaving_edited(PresetCollection& presets, const std::string& name, PresetService::Unsaved unsaved)
{
    if (!presets.current_is_dirty() || name == presets.get_selected_preset_name()) {
        presets.select_preset_by_name(name, false);
        return;
    }
    const DynamicPrintConfig       edited = presets.get_edited_preset().config;
    const std::vector<std::string> keys   = presets.current_dirty_options();
    presets.discard_current_changes();
    presets.select_preset_by_name(name, false);
    if (unsaved == PresetService::Unsaved::Transfer) {
        presets.get_edited_preset().config.apply_only(edited, keys);
        presets.update_dirty();
    }
}

} // namespace

PresetService::PresetService(EventBus* events) : m_events(events) {}

PresetService::~PresetService() = default;

bool PresetService::load(std::string& error)
{
    std::lock_guard lock(m_mutex);
    m_app_config = std::make_unique<AppConfig>();
    try {
        if (m_app_config->exists()) {
            if (std::string message = m_app_config->load(); !message.empty()) {
                error = "Cannot read " + m_app_config->config_path() + ": " + message;
                return false;
            }
        }
    } catch (const std::exception& ex) {
        error = "Cannot read " + m_app_config->config_path() + ": " + ex.what();
        return false;
    }

    // A first start: the generic printers of the default bundle, so that there is something to slice with.
    if (m_app_config->vendors().empty()) {
        const auto& vendors = catalog_bundle().vendors;
        if (const auto it = vendors.find(PresetBundle::ORCA_DEFAULT_BUNDLE); it != vendors.end())
            for (const VendorProfile::PrinterModel& model : it->second.models)
                for (const VendorProfile::PrinterVariant& variant : model.variants)
                    m_app_config->set_variant(it->second.id, model.id, variant.name, true);
        // Selected where the desktop's setup wizard would have the user pick: a plain printer, not the
        // first of the list (a belt printer, which arranges and slices unlike most).
        m_app_config->set("presets", PRESET_PRINTER_NAME, FIRST_START_PRINTER);
    }
    return reload(error);
}

const PresetBundle& PresetService::catalog_bundle() const
{
    if (!m_catalog) {
        m_catalog = std::make_unique<PresetBundle>();
        const auto [substitutions, errors] = m_catalog->load_system_models_from_json(SUBSTITUTION_RULE);
        if (!errors.empty())
            BOOST_LOG_TRIVIAL(warning) << "printer catalog: " << errors;
    }
    return *m_catalog;
}

bool PresetService::reload(std::string& error)
{
    check_installed_vendor_profiles(*m_app_config);
    auto bundle = std::make_unique<PresetBundle>();
    try {
        bundle->setup_directories();
        std::string errors;
        bundle->load_presets(*m_app_config, SUBSTITUTION_RULE, PresetBundle::PresetPreferences(), &errors);
        if (!errors.empty())
            BOOST_LOG_TRIVIAL(warning) << "presets: " << errors;
    } catch (const std::exception& ex) {
        error = std::string("Cannot load the presets: ") + ex.what();
        return false;
    }
    bundle->update_multi_material_filament_presets();
    m_bundle = std::move(bundle);
    m_filament_slot = 0;
    m_flush.forget();
    if (!m_bundle->filament_presets.empty())
        m_bundle->filaments.select_preset_by_name(m_bundle->filament_presets.front(), false);
    save_selections();
    return true;
}

static json surface_choices(PresetBundle& b)
{
    const auto& printer = b.printers.get_edited_preset().config;
    // PlateSettingsDialog's Bed type: the types of the printer model, offered when the printer takes several.
    json                               bed_types = json::array();
    const VendorProfile::PrinterModel* model     = PresetUtils::system_printer_model(b.printers.get_selected_preset());
    if (model == nullptr && b.printers.get_selected_preset_parent() != nullptr)
        model = PresetUtils::system_printer_model(*b.printers.get_selected_preset_parent());
    const ConfigOptionDef* bed_type_def = print_config_def.get("curr_bed_type");
    for (size_t i = 0; i < bed_type_def->enum_labels.size() && i < bed_type_def->enum_values.size(); ++i) {
        const auto& unsupported = model != nullptr ? model->not_support_bed_types : std::vector<std::string>();
        if (std::find(unsupported.begin(), unsupported.end(), bed_type_def->enum_labels[i]) == unsupported.end())
            bed_types.push_back(bed_type_def->enum_values[i]);
    }
    const bool bed_types_selectable = b.is_bbl_vendor() || (printer.has("support_multi_bed_types") && printer.opt_bool("support_multi_bed_types"));

    return {{"types", std::move(bed_types)}, {"selectable", bed_types_selectable}};
}

static bool supports_surface(const json& choices, const std::string& surface)
{
    const auto& types = choices.at("types");
    return choices.at("selectable") == true && std::find(types.begin(), types.end(), surface) != types.end();
}

void PresetService::select_surface()
{
    auto& printer = m_bundle->printers.get_edited_preset();
    auto bed = printer.get_default_bed_type(m_bundle.get());
    const auto choices = surface_choices(*m_bundle);
    const auto saved = m_app_config->get_printer_setting(printer.name, "curr_bed_type");
    const auto& values = print_config_def.get("curr_bed_type")->enum_values;
    for (size_t i = 0; i < values.size(); ++i)
        if (saved == std::to_string(i + 1) && supports_surface(choices, values[i]))
            bed = static_cast<BedType>(i + 1);
    m_bundle->project_config.set_key_value("curr_bed_type", new ConfigOptionEnum<BedType>(bed));
}

std::vector<std::string> PresetService::project_surfaces(const std::string& id)
{
    std::lock_guard lock(m_mutex);
    if (m_workspaces.count(id) && !m_workspaces.at(id).data.is_null())
        activate(id);
    auto choices = surface_choices(*m_bundle);
    if (choices.at("selectable") == false)
        return {m_bundle->project_config.opt_serialize("curr_bed_type")};
    return choices.at("types").get<std::vector<std::string>>();
}

void PresetService::import_project_settings(const std::string& id, const DynamicPrintConfig& source, bool complete)
{
    std::lock_guard lock(m_mutex);
    if (!m_workspaces.count(id))
        return;
    activate(id);
    auto& bundle = *m_bundle;
    auto& config = bundle.project_config;
    if (complete) {
        const auto previous = capture();
        try {
            auto select = [&](PresetCollection& collection, const char* key) {
                if (!source.has(key) || source.opt_string(key).empty())
                    return;
                const auto& name = source.opt_string(key);
                const auto* preset = collection.find_preset(name);
                if (!preset || !preset->is_visible)
                    throw std::invalid_argument("Unavailable preset: " + name);
                collection.select_preset_by_name(name, true);
            };
            select(bundle.printers, "printer_settings_id");
            select(bundle.prints, "print_settings_id");
            auto apply = [&](PresetCollection& collection) {
                auto& target = collection.get_edited_preset().config;
                for (const auto& key : target.keys()) {
                    // Never let an archive enable server-side executables or replace credentials.
                    if (!source.has(key) || key == "post_process" || key.find("plugin") != std::string::npos ||
                        key.find("printhost") == 0 || key.find("print_host") == 0 || key == "inherits" ||
                        key == "compatible_printers" || key == "compatible_prints" || key.find("_settings_id") != std::string::npos)
                        continue;
                    target.apply_only(source, {key});
                }
                collection.update_dirty();
            };
            apply(bundle.printers);
            apply(bundle.prints);
            bundle.update_compatible(PresetSelectCompatibleType::Never);
            const auto* palette = source.option<ConfigOptionStrings>("filament_colour");
            const auto* names = source.option<ConfigOptionStrings>("filament_settings_id");
            if (palette && !palette->values.empty()) {
                const auto n = palette->values.size();
                if (n > MAXIMUM_EXTRUDER_NUMBER)
                    throw std::invalid_argument("Too many filament slots.");
                bundle.set_num_filaments(unsigned(n), "");
                for (size_t i = 0; i < n; ++i) {
                    if (!names || i >= names->values.size() || names->values[i].empty())
                        continue;
                    const auto* f = bundle.filaments.find_preset(names->values[i]);
                    if (!f || !f->is_visible || !f->is_compatible)
                        throw std::invalid_argument("Unavailable filament: " + names->values[i]);
                    bundle.set_filament_preset(i, f->name);
                }
                m_filament_slot = 0;
                bundle.filaments.select_preset_by_name(bundle.filament_presets.front(), true);
            }
            for (const auto& key : config.keys())
                if (source.has(key))
                    config.apply_only(source, {key});
            auto& filament = bundle.filaments.get_edited_preset().config;
            m_slot_changes = json::object();
            const auto defaults = bundle.full_config();
            for (const auto& key : Preset::filament_options()) {
                if (!source.has(key) || !filament.has(key) || !defaults.has(key) || config.has(key) ||
                    key == "inherits" || key == "filament_settings_id" || key.find("compatible_") == 0 ||
                    source.opt_serialize(key) == defaults.opt_serialize(key))
                    continue;
                auto* option = dynamic_cast<ConfigOptionVectorBase*>(filament.option(key));
                const auto* values = dynamic_cast<const ConfigOptionVectorBase*>(source.option(key));
                if (!values || values->empty() || !option || option->empty())
                    continue;
                if (bundle.filament_presets.size() == 1)
                    filament.apply_only(source, {key});
                else {
                    // A merged config can have different values even for repeated preset names.
                    m_slot_changes[key] = source.opt_serialize(key);
                    option->set_at(values, 0, 0);
                }
            }
            bundle.filaments.update_dirty();
            m_flush.refresh(bundle, false);
            ++m_generation;
            m_workspaces[id] = {capture(), generation()};
            changed();
            return;
        } catch (...) {
            restore(previous);
            throw;
        }
    }
    bool modified = false;
    if (source.has("curr_bed_type")) {
        const auto surface = source.opt_serialize("curr_bed_type");
        if (surface != config.opt_serialize("curr_bed_type") && supports_surface(surface_choices(bundle), surface)) {
            ConfigSubstitutionContext substitutions(SUBSTITUTION_RULE);
            config.set_deserialize("curr_bed_type", surface, substitutions);
            modified = true;
        }
    }

    // Part and painted-face assignments are one-based indices. Preserve the order,
    // including duplicates and unused slots, without installing presets from the file.
    const auto* palette = source.option<ConfigOptionStrings>("filament_colour");
    const auto* names = source.option<ConfigOptionStrings>("filament_settings_id");
    if (palette && !palette->values.empty() && palette->values.size() <= MAXIMUM_EXTRUDER_NUMBER) {
        const auto count = palette->values.size();
        if (count != bundle.filament_presets.size())
            bundle.set_num_filaments(unsigned(count), "");
        auto& colors = config.option<ConfigOptionStrings>("filament_colour")->values;
        auto& multi = config.option<ConfigOptionStrings>("filament_multi_colour")->values;
        for (size_t i = 0; i < count; ++i) {
            const auto& color = palette->values[i];
            if (valid_filament_color(color))
                multi[i] = colors[i] = color;
            if (names && i < names->values.size() && !names->values[i].empty()) {
                const auto* preset = bundle.filaments.find_preset(names->values[i]);
                if (preset && preset->is_visible && preset->is_compatible &&
                    !(i == m_filament_slot && bundle.filaments.current_is_dirty()))
                    bundle.set_filament_preset(i, preset->name);
            }
        }
        sync_filament_slot();
        m_flush.refresh(bundle, m_app_config->get("auto_calculate_flush") != "disabled");
        modified = true;
    }
    if (!modified)
        return;
    ++m_generation;
    m_workspaces[id] = {capture(), generation()};
    changed();
}

void PresetService::export_selections()
{
    // export_selections copies this application preference into the printer record.
    // Switching workspaces or importing a project must not overwrite it.
    const auto preferred = m_app_config->get_printer_setting(m_bundle->printers.get_selected_preset_name(), "curr_bed_type");
    m_app_config->set("curr_bed_type", preferred);
    m_bundle->export_selections(*m_app_config);
}

void PresetService::save_selections()
{
    // Every change of the selections comes through here.
    m_flush.refresh(*m_bundle, m_app_config->get("auto_calculate_flush") != "disabled");
    export_selections();
    try {
        ConfigThread::run([this] { m_app_config->save(); });
    } catch (const std::exception& ex) {
        BOOST_LOG_TRIVIAL(error) << "Cannot save " << m_app_config->config_path() << ": " << ex.what();
    }
}

// A printer switch can replace incompatible slot assignments.
void PresetService::sync_filament_slot()
{
    auto& b = *m_bundle;
    if (m_filament_slot >= b.filament_presets.size())
        m_filament_slot = 0;
    if (!b.filament_presets.empty() && b.filament_presets[m_filament_slot] != b.filaments.get_selected_preset_name())
        b.filaments.select_preset_by_name(b.filament_presets[m_filament_slot], false);
}

void PresetService::changed()
{
    if (m_events != nullptr)
        m_events->publish("presets.changed", json::object());
}

json PresetService::state() const
{
    std::lock_guard lock(m_mutex);
    return state_locked();
}

json PresetService::state_locked() const
{
    const PresetBundle& b = *m_bundle;

    json filament_colors = json::array();
    const auto* colors = b.project_config.option<ConfigOptionStrings>("filament_colour");
    for (size_t i = 0; i < b.filament_presets.size(); ++i)
        filament_colors.push_back(colors && i < colors->values.size() && !colors->values[i].empty()
            ? colors->values[i] : filament_color(b.filaments, b.filament_presets[i]));

    const DynamicPrintConfig& printer = b.printers.get_edited_preset().config;
    const auto*               height  = printer.option<ConfigOptionFloat>("printable_height");

    const auto choices = surface_choices(*m_bundle);
    json printer_state = printer_card();
    printer_state["selected"] = b.printers.get_selected_preset_name();
    printer_state["dirty"]    = b.printers.current_is_dirty();
    printer_state["presets"]  = preset_list(b.printers, false);

    return {{"printer", std::move(printer_state)},
            {"print",
             {{"selected", b.prints.get_selected_preset_name()}, {"dirty", b.prints.current_is_dirty()}, {"presets", preset_list(b.prints, true)}}},
            {"filament",
             {{"selected", b.filament_presets},
              {"colors", filament_colors},
              {"editing", m_filament_slot},
              {"dirty", b.filaments.current_is_dirty()},
              {"presets", preset_list(b.filaments, true)}}},
            {"bed",
             {{"custom_model", bed_asset_name(printer.opt_string("bed_custom_model"))},
              {"custom_texture", bed_asset_name(printer.opt_string("bed_custom_texture"))},
              {"area", points(printer.option<ConfigOptionPoints>("printable_area"))},
              {"exclude", points(printer.option<ConfigOptionPoints>("bed_exclude_area"))},
              {"height", height != nullptr ? height->value : 0.},
              {"types", choices.at("types")},
              {"selected", b.project_config.opt_serialize("curr_bed_type")},
              {"types_selectable", choices.at("selectable")}}}};
}

// What the desktop sidebar's printer card and variant box show (Sidebar::update_printer_thumbnail and
// the variant box's part of Sidebar::update_presets).
json PresetService::printer_card() const
{
    PresetBundle&             b      = *m_bundle;
    const DynamicPrintConfig& config = b.printers.get_edited_preset().config;

    json              model    = nullptr;
    const std::string model_id = config.opt_string("printer_model");
    for (const auto& [vendor_id, vendor] : b.vendors) {
        for (const VendorProfile::PrinterModel& m : vendor.models)
            if (!model_id.empty() && (m.id == model_id || m.name == model_id)) {
                model = {{"vendor", vendor.id}, {"id", model_id}, {"device_id", m.model_id}, {"name", m.name}, {"cover", !cover_path(vendor.id, model_id).empty()}};
                break;
            }
        if (!model.is_null())
            break;
    }

    // The variants of the model, and the nozzle the printer has if no variant names it.
    std::vector<std::string> variants   = b.printers.diameters_of_selected_printer();
    const auto*              nozzles    = config.option<ConfigOptionFloats>("nozzle_diameter");
    const std::string        nozzle_dia = nozzles != nullptr && !nozzles->values.empty() ? diameter_string(nozzles->values.front()) : "";
    variants.erase(std::remove(variants.begin(), variants.end(), std::string()), variants.end());
    if (!nozzle_dia.empty() && std::find(variants.begin(), variants.end(), nozzle_dia) == variants.end())
        variants.push_back(nozzle_dia);
    // A named variant ("0.4 High Flow") shows while the nozzle is the one it names.
    const std::string& printer_variant = config.opt_string("printer_variant");
    const bool         keep_variant    = printer_variant.substr(0, printer_variant.find_first_not_of("0123456789.")) == nozzle_dia &&
                              std::find(variants.begin(), variants.end(), printer_variant) != variants.end();

    std::string nozzle_type;
    if (const ConfigOption* types = config.option("nozzle_type"); types != nullptr) {
        nozzle_type = types->serialize();
        nozzle_type = nozzle_type.substr(0, nozzle_type.find(','));
    }

    return {{"model", model}, {"variant", keep_variant ? printer_variant : nozzle_dia}, {"variants", variants}, {"nozzle_type", nozzle_type}};
}

std::string PresetService::cover_path(const std::string& vendor_id, const std::string& model_id) const
{
    // Only a model of an installed vendor: the names come from a URL.
    const auto vendor = m_bundle->vendors.find(vendor_id);
    if (vendor == m_bundle->vendors.end())
        return {};
    const bool known = std::any_of(vendor->second.models.begin(), vendor->second.models.end(),
                                   [&](const VendorProfile::PrinterModel& m) { return m.id == model_id || m.name == model_id; });
    if (!known || model_id.find_first_of("/\\") != std::string::npos || model_id.find("..") != std::string::npos)
        return {};
    const boost::filesystem::path path = boost::filesystem::path(resources_dir()) / "profiles" / vendor->second.id / (model_id + "_cover.png");
    boost::system::error_code ec;
    return boost::filesystem::is_regular_file(path, ec) ? path.string() : std::string();
}

bool PresetService::select_variant(const std::string& variant, std::string& error, Unsaved unsaved, std::vector<std::string>* modified)
{
    {
        std::lock_guard lock(m_mutex);
        if (printer_card()["variant"] == variant)
            return true;
        PresetBundle& b      = *m_bundle;
        Preset*       preset = b.get_similar_printer_preset({}, variant);
        if (preset == nullptr || preset->config.opt_string("printer_variant") != variant) {
            error = "The printer has no variant \"" + variant + "\".";
            return false;
        }
        if (!may_leave_edited(b.printers, preset->name, unsaved, error, modified))
            return false;
        preset->is_visible = true;
        if (b.filaments.current_is_dirty()) {
            error = "Save or discard filament changes before changing printers.";
            return false;
        }
        select_leaving_edited(b.printers, preset->name, unsaved);
        select_surface();
        b.update_compatible(PresetSelectCompatibleType::Always);
        b.update_multi_material_filament_presets();
        sync_filament_slot();
        save_selections();
        ++m_generation;
    }
    changed();
    return true;
}


bool PresetService::edited_config(const std::string& type, json& out, std::string& error) const
{
    std::lock_guard         lock(m_mutex);
    const PresetCollection* presets = editable_collection(*m_bundle, type);
    if (presets == nullptr) {
        error = std::string("The preset type is ") + EDITABLE_TYPES + ".";
        return false;
    }
    const Preset& edited = presets->get_edited_preset();
    json          values = json::object();
    for (const std::string& key : edited.config.keys())
        values[key] = edited.config.opt_serialize(key);
    out = {{"type", type}, {"preset", edited.name}, {"values", std::move(values)}, {"modified", presets->current_dirty_options()}};
    if (type == "printer") {
        // TabPrinter::extruder_variant_index maps physical tools to the flattened nozzle variants.
        const auto* drives = edited.config.option<ConfigOptionEnumsGeneric>("extruder_type");
        const auto* volumes = m_bundle->project_config.option<ConfigOptionEnumsGeneric>("nozzle_volume_type");
        if (drives && volumes) {
            out["variant_keys"] = printer_options_with_variant_1;
            for (size_t i = 0; i < drives->values.size(); ++i) {
                const auto volume = i < volumes->values.size() ? NozzleVolumeType(volumes->values[i]) : nvtStandard;
                const int index = edited.config.get_index_for_extruder(int(i + 1), "printer_extruder_id",
                    ExtruderType(drives->values[i]), volume, "printer_extruder_variant");
                out["variant_indices"].push_back(index < 0 ? int(i) : index);
            }
        }
    }
    if (type == "print") {
        DynamicPrintConfig copy = edited.config;
        process_toggles(*m_bundle, copy, out);
    }
    return true;
}

bool PresetService::edit_config(const std::string& type, const json& changes, std::string& error,
                                const json& request, json* question)
{
    {
        std::lock_guard   lock(m_mutex);
        PresetCollection* presets = editable_collection(*m_bundle, type);
        if (presets == nullptr) {
            error = std::string("The preset type is ") + EDITABLE_TYPES + ".";
            return false;
        }
        if (!changes.is_array()) {
            error = "Expected [{\"key\", \"value\", \"index\"?}].";
            return false;
        }
        // On a copy, so that a bad value leaves the preset as it was.
        DynamicPrintConfig        config = presets->get_edited_preset().config;
        ConfigSubstitutionContext substitutions(ForwardCompatibilitySubstitutionRule::Disable);
        for (const json& change : changes) {
            if (!change.is_object() || !change.contains("key") || !change["key"].is_string() || !change.contains("value") ||
                !change["value"].is_string() || (change.contains("index") && !(change["index"].is_number_integer() && change["index"].get<long long>() >= 0))) {
                error = "Expected [{\"key\", \"value\", \"index\"?}], each value serialized as in a preset file.";
                return false;
            }
            const std::string key   = change["key"].get<std::string>();
            const std::string value = change["value"].get<std::string>();
            if (!config.has(key)) {
                error = "\"" + key + "\" is not a setting of the " + type + " preset.";
                return false;
            }
            try {
                if (change.contains("index")) {
                    const size_t                  index  = change["index"].get<size_t>();
                    auto*                         vector = dynamic_cast<ConfigOptionVectorBase*>(config.optptr(key));
                    std::unique_ptr<ConfigOption> one(config.def()->get(key)->create_empty_option());
                    if (vector == nullptr || index >= vector->size() || !one->deserialize(value) ||
                        static_cast<const ConfigOptionVectorBase*>(one.get())->size() != 1) {
                        error = "Cannot set element " + std::to_string(index) + " of \"" + key + "\" to \"" + value + "\".";
                        return false;
                    }
                    vector->set_at(one.get(), index, 0);
                } else {
                    config.set_deserialize(key, value, substitutions);
                }
            } catch (const std::exception& ex) {
                error = "Cannot set \"" + key + "\" to \"" + value + "\": " + ex.what();
                return false;
            }
        }
        if (type == "print") {
            const json answers = request.value("answers", json::object());
            if (!answers.is_object() || !std::all_of(answers.begin(), answers.end(), [](const json& a) { return a.is_boolean(); })) {
                error = "Expected boolean answers.";
                return false;
            }
            json prompt;
            if (!answers.empty() && (!request.contains("generation") || request["generation"] != generation())) {
                prompt = {{"error", "stale_config"}, {"id", ""}, {"message", "Settings changed. Please try again."}};
            } else if (!update_process(*m_bundle, config, answers, prompt)) {
                prompt["error"] = "config_question";
            }
            if (!prompt.is_null()) {
                error = prompt.at("message").get<std::string>();
                prompt["generation"] = generation();
                if (question)
                    *question = std::move(prompt);
                return false;
            }
        }
        presets->get_edited_preset().config = std::move(config);
        presets->update_dirty();
        if (type == "printer" || type == "print" ||
            std::any_of(changes.begin(), changes.end(), [](const json& item) {
                return item.at("key") == "compatible_printers" || item.at("key") == "compatible_prints";
            }))
            m_bundle->update_compatible(PresetSelectCompatibleType::Never);
        ++m_generation;
    }
    changed();
    return true;
}

bool PresetService::check_name(const std::string& type, const std::string& name, json& out, std::string& error) const
{
    std::lock_guard         lock(m_mutex);
    const PresetCollection* presets = editable_collection(*m_bundle, type);
    if (presets == nullptr) {
        error = std::string("The preset type is ") + EDITABLE_TYPES + ".";
        return false;
    }
    const PresetNameCheck check  = check_preset_name(*presets, name);
    const char*           status = check.status == PresetNameCheck::Status::Valid   ? "valid" :
                                   check.status == PresetNameCheck::Status::Warning ? "warning" :
                                                                                      "invalid";
    out = {{"status", status}, {"reason", check.reason}, {"message", check.message}};
    return true;
}

// As the desktop's Tab::save_preset, after its SavePresetDialog accepted the name.
bool PresetService::used_elsewhere(const std::string& type, const std::string& name) const
{
    for (const auto& [id, other] : m_workspaces) {
        if (id == m_active || other.data.is_null())
            continue;
        if (other.data.at(type).at("name") == name)
            return true;
        if (type == "filament")
            for (const auto& slot : other.data.at("slots"))
                if (slot == name)
                    return true;
    }
    return false;
}

bool PresetService::save_preset(const std::string& type, const std::string& name_in, bool detach, std::string& error,
                                const std::string& rename_from)
{
    {
        std::lock_guard   lock(m_mutex);
        PresetCollection* presets = editable_collection(*m_bundle, type);
        if (presets == nullptr) {
            error = std::string("The preset type is ") + EDITABLE_TYPES + ".";
            return false;
        }
        std::string name = name_in;
        if (name.empty())
            name = presets->get_selected_preset_name();
        if (const PresetNameCheck check = check_preset_name(*presets, name); check.status == PresetNameCheck::Status::Invalid) {
            error = check.message;
            return false;
        }
        const bool existed = presets->find_preset(name, false) != nullptr;
        if ((existed && used_elsewhere(type, name)) || (!rename_from.empty() && used_elsewhere(type, rename_from))) {
            error = "Another project uses this preset. Save a copy under a new name.";
            return false;
        }
        if (!rename_from.empty()) {
            const Preset& current = presets->get_selected_preset();
            if (existed || current.name != rename_from || !current.is_user() || !current.can_overwrite() ||
                current.is_project_embedded || current.is_external || detach) {
                error = "Rename requires a selected user preset and an unused name.";
                return false;
            }
            for (const Preset& other : *presets)
                if (other.inherits() == rename_from) {
                    error = "Other presets inherit this preset.";
                    return false;
                }
            if (type == "printer" && (!m_bundle->filaments.get_user_presets_for_printer(rename_from).empty() ||
                                      !m_bundle->prints.get_user_presets_for_printer(rename_from).empty())) {
                error = "Other presets are attached to this printer.";
                return false;
            }
            Preset target = current;
            target.name = name;
            boost::system::error_code ec;
            if (boost::filesystem::symlink_status(presets->path_for_preset(target), ec).type() != boost::filesystem::file_not_found) {
                error = "The destination preset file already exists or cannot be checked.";
                return false;
            }
            // Saving a base as a child would leave the new name dependent on the old one.
            detach = current.inherits().empty();
        }
        try {
            presets->save_current_preset(name, detach);
        } catch (const std::exception& ex) {
            error = "Cannot save the preset \"" + name + "\": " + ex.what();
            return false;
        }
        Preset* saved = presets->find_preset(name, false, true);
        if (saved == nullptr || presets->get_selected_preset_name() != name) {
            error = "Cannot save the preset \"" + name + "\".";
            return false;
        }
        // What the desktop's preset sync reads, should this data directory be used by the desktop app.
        saved->sync_info = existed ? "update" : "create";
        saved->save_info();
        if (!rename_from.empty()) {
            boost::system::error_code ec;
            if (!boost::filesystem::is_regular_file(saved->file, ec) || boost::filesystem::file_size(saved->file, ec) == 0 || ec) {
                error = "The renamed preset could not be written.";
                return false;
            }
            presets->select_preset_by_name(rename_from, false);
            if (presets->get_selected_preset_name() != rename_from || !presets->delete_current_preset()) {
                error = "The copy was saved, but the original could not be removed.";
                return false;
            }
            presets->select_preset_by_name(name, false);
            if (type == "filament")
                for (auto& slot : m_bundle->filament_presets)
                    if (slot == rename_from)
                        slot = name;
        }
        if (type == "filament")
            m_bundle->set_filament_preset(m_filament_slot, name);
        // A saved preset can change which presets are compatible; keep the selected ones, as the desktop does.
        m_bundle->update_compatible(PresetSelectCompatibleType::Never);
        save_selections();
        ++m_generation;
    }
    changed();
    return true;
}

bool PresetService::discard_changes(const std::string& type, std::string& error)
{
    {
        std::lock_guard   lock(m_mutex);
        PresetCollection* presets = editable_collection(*m_bundle, type);
        if (presets == nullptr) {
            error = std::string("The preset type is ") + EDITABLE_TYPES + ".";
            return false;
        }
        presets->discard_current_changes();
        m_bundle->update_compatible(PresetSelectCompatibleType::Never);
        ++m_generation;
    }
    changed();
    return true;
}

// As the desktop's Tab::delete_preset, then Tab::select_preset("", true).
bool PresetService::delete_preset(
    const std::string& type, const std::string& name, std::string& error, std::vector<std::string>* blocking, std::string* reason)
{
    {
        std::lock_guard   lock(m_mutex);
        PresetBundle&     b       = *m_bundle;
        PresetCollection* presets = editable_collection(b, type);
        if (presets == nullptr) {
            error = std::string("The preset type is ") + EDITABLE_TYPES + ".";
            return false;
        }
        Preset& selected = presets->get_selected_preset();
        if (selected.name != name) {
            error = "\"" + name + "\" is not the selected preset.";
            return false;
        }
        if (used_elsewhere(type, name)) {
            error = "Another project uses this preset.";
            return false;
        }
        if (!selected.can_overwrite()) {
            error = "\"" + name + "\" is a system preset, which cannot be deleted.";
            return false;
        }
        std::vector<std::string> others;
        if (presets->get_preset_base(selected) == &selected) {
            for (const Preset& other : *presets)
                if (other.inherits() == selected.name)
                    others.push_back(other.name);
            if (!others.empty()) {
                error = "Presets inherited by other presets cannot be deleted!";
                if (blocking != nullptr)
                    *blocking = std::move(others);
                if (reason != nullptr)
                    *reason = "inherited";
                return false;
            }
            // The desktop deletes a custom printer's own processes and filaments along with it, after asking.
            if (type == "printer") {
                for (const Preset* preset : b.filaments.get_user_presets_for_printer(selected.name))
                    others.push_back(preset->name);
                for (const Preset* preset : b.prints.get_user_presets_for_printer(selected.name))
                    others.push_back(preset->name);
                if (!others.empty()) {
                    error = "Presets are attached to this printer. Those presets would be deleted if the printer is deleted.";
                    if (blocking != nullptr)
                        *blocking = std::move(others);
                    if (reason != nullptr)
                        *reason = "attached";
                    return false;
                }
            }
        }

        // The preset to select after: the parent, else the next visible preset (Tab::select_preset).
        const std::string parent = selected.inherits();
        presets->discard_current_changes();
        try {
            if (!presets->delete_current_preset()) {
                error = "Cannot delete the preset \"" + name + "\".";
                return false;
            }
        } catch (const std::exception& ex) {
            error = "Cannot delete the preset \"" + name + "\": " + ex.what();
            return false;
        }
        if (!parent.empty())
            presets->select_preset_by_name(parent, false);
        b.update_compatible(PresetSelectCompatibleType::Always);
        if (type == "filament") {
            for (auto& slot : b.filament_presets)
                if (slot == name)
                    slot = b.filaments.get_selected_preset_name();
        }
        if (type == "printer")
            b.update_multi_material_filament_presets();
        sync_filament_slot();
        save_selections();
        ++m_generation;
    }
    changed();
    return true;
}

bool PresetService::select(
    const std::string& type, const std::string& name, size_t slot, std::string& error, Unsaved unsaved, std::vector<std::string>* modified)
{
    {
        std::lock_guard lock(m_mutex);
        PresetBundle& b = *m_bundle;
        if (type == "printer") {
            const Preset* preset = b.printers.find_preset(name);
            if (preset == nullptr || !preset->is_visible) {
                error = "No printer preset \"" + name + "\".";
                return false;
            }
            if (!may_leave_edited(b.printers, name, unsaved, error, modified))
                return false;
            if (b.filaments.current_is_dirty()) {
                error = "Save or discard filament changes before changing printers.";
                return false;
            }
            select_leaving_edited(b.printers, name, unsaved);
            select_surface();
            // As the desktop's plater does when the printer changes: keep the process and filaments that
            // suit the new printer, replace the others.
            b.update_compatible(PresetSelectCompatibleType::Always);
            b.update_multi_material_filament_presets();
            sync_filament_slot();
        } else if (type == "print") {
            const Preset* preset = b.prints.find_preset(name);
            if (preset == nullptr || !preset->is_visible || !preset->is_compatible) {
                error = "No process preset \"" + name + "\" for this printer.";
                return false;
            }
            if (!may_leave_edited(b.prints, name, unsaved, error, modified))
                return false;
            select_leaving_edited(b.prints, name, unsaved);
        } else if (type == "filament") {
            const Preset* preset = b.filaments.find_preset(name);
            if (preset == nullptr || !preset->is_visible || !preset->is_compatible) {
                error = "No filament preset \"" + name + "\" for this printer.";
                return false;
            }
            if (slot >= b.filament_presets.size()) {
                error = "No filament slot " + std::to_string(slot + 1) + ".";
                return false;
            }
            if (!may_leave_edited(b.filaments, name, unsaved, error, modified))
                return false;
            if (name != b.filaments.get_selected_preset_name())
                select_leaving_edited(b.filaments, name, unsaved);
            if (b.filament_presets[slot] != name)
                m_slot_changes.clear();
            b.set_filament_preset(slot, name);
            // The same preset name can occur in multiple slots with distinct project values.
            if (slot != m_filament_slot && !m_slot_changes.empty()) {
                auto& edited = b.filaments.get_edited_preset().config;
                const auto merged = project_config(m_active);
                for (const auto& [key, value] : m_slot_changes.items()) {
                    auto* option = dynamic_cast<ConfigOptionVectorBase*>(edited.option(key));
                    const auto* values = dynamic_cast<const ConfigOptionVectorBase*>(merged.option(key));
                    if (option && !option->empty() && values && slot < values->size())
                        option->set_at(values, 0, slot);
                }
                b.filaments.update_dirty();
            }
            m_filament_slot = slot;
        } else {
            error = "Unknown preset type \"" + type + "\".";
            return false;
        }
        save_selections();
        ++m_generation;
    }
    changed();
    return true;
}

bool PresetService::set_filament_count(size_t count, const std::string& colour, std::string& error)
{
    if (count < 1 || count > MAXIMUM_EXTRUDER_NUMBER) {
        error = "A project has 1 to " + std::to_string(MAXIMUM_EXTRUDER_NUMBER) + " filaments.";
        return false;
    }
    {
        std::lock_guard lock(m_mutex);
        if (m_bundle->filament_presets.size() == count)
            return true;
        if (m_filament_slot >= count && m_bundle->filaments.current_is_dirty()) {
            error = "Save or discard filament changes before removing this slot.";
            return false;
        }
        m_bundle->set_num_filaments(unsigned(count), colour);
        if (m_filament_slot >= count) {
            m_filament_slot = 0;
            m_bundle->filaments.select_preset_by_name(m_bundle->filament_presets.front(), false);
        }
        save_selections();
        ++m_generation;
    }
    changed();
    return true;
}

// The project owns the undo step for the palette and the model together.
json PresetService::remove_last_filament(const std::string& id, int slot, int replacement, json& previous)
{
    std::lock_guard lock(m_mutex);
    activate(id);
    if (slot < 2 || size_t(slot) != m_bundle->filament_presets.size() || replacement < 1 || replacement >= slot)
        throw std::invalid_argument("Check the last filament and its replacement.");
    previous = capture();
    auto merged = project_config(id);
    std::string error;
    if (!set_filament_count(slot - 1, "", error))
        throw std::invalid_argument(error);
    // Keep imported per-slot settings for the surviving filaments, including repeated presets.
    for (auto& [key, value] : m_slot_changes.items()) {
        auto* values = dynamic_cast<ConfigOptionVectorBase*>(merged.option(key));
        if (values && values->size() == size_t(slot)) {
            values->resize(slot - 1);
            value = merged.opt_serialize(key);
        }
    }
    remap_feature_filaments(m_bundle->prints.get_edited_preset().config, {{slot - 1, replacement - 1}});
    m_workspaces[id] = {capture(), generation()};
    return state_locked();
}

json PresetService::catalog() const
{
    std::lock_guard lock(m_mutex);
    json vendors = json::array();
    for (const auto& [id, vendor] : catalog_bundle().vendors) {
        json models = json::array();
        for (const VendorProfile::PrinterModel& model : vendor.models) {
            if (model.technology != ptFFF)
                continue;
            json variants  = json::array();
            json installed = json::array();
            for (const VendorProfile::PrinterVariant& variant : model.variants) {
                variants.push_back(variant.name);
                if (m_app_config->get_variant(vendor.id, model.id, variant.name))
                    installed.push_back(variant.name);
            }
            models.push_back({{"id", model.id}, {"name", model.name}, {"family", model.family}, {"variants", variants}, {"installed", installed}});
        }
        if (!models.empty())
            vendors.push_back({{"id", vendor.id}, {"name", vendor.name}, {"models", models}});
    }
    return {{"vendors", vendors}};
}

bool PresetService::set_installed_variants(const std::string&              vendor_id,
                                           const std::string&              model_id,
                                           const std::vector<std::string>& variants,
                                           std::string&                    error)
{
    {
        std::lock_guard lock(m_mutex);
        const auto&     vendors = catalog_bundle().vendors;
        const auto      vendor  = vendors.find(vendor_id);
        const auto*     model   = vendor == vendors.end() ? nullptr : [&]() -> const VendorProfile::PrinterModel* {
            for (const VendorProfile::PrinterModel& m : vendor->second.models)
                if (m.id == model_id && m.technology == ptFFF)
                    return &m;
            return nullptr;
        }();
        if (model == nullptr) {
            error = "No printer model \"" + model_id + "\" of vendor \"" + vendor_id + "\".";
            return false;
        }
        for (const std::string& name : variants)
            if (model->variant(name) == nullptr) {
                error = "The " + model->name + " has no variant \"" + name + "\".";
                return false;
            }

        if (m_bundle->filaments.current_is_dirty() || m_bundle->prints.current_is_dirty() || m_bundle->printers.current_is_dirty()) {
            error = "Save or discard preset changes before changing installed printers.";
            return false;
        }
        for (const auto& preset : m_bundle->printers.get_presets()) {
            if (preset.vendor && preset.vendor->id == vendor_id && preset.is_visible &&
                preset.config.opt_string("printer_model") == model_id &&
                std::find(variants.begin(), variants.end(), preset.config.opt_string("printer_variant")) == variants.end() &&
                used_elsewhere("printer", preset.name)) {
                error = "Another project uses this printer variant.";
                return false;
            }
        }
        const bool first_install = !variants.empty() && std::none_of(model->variants.begin(), model->variants.end(),
            [&](const auto& v) { return m_app_config->get_variant(vendor_id, model_id, v.name); });
        export_selections();
        if (first_install && vendor_id == "Elegoo" && model->model_id == "elegoo-elegoo-centauri-carbon-2") {
            const auto& section = AppConfig::SECTION_FILAMENTS;
            std::map<std::string, std::string> installed;
            if (m_app_config->has_section(section))
                installed = m_app_config->get_section(section);
            for (const auto& name : model->default_materials)
                installed[name] = "true";
            m_app_config->set_section(section, installed);
        }
        for (const VendorProfile::PrinterVariant& variant : model->variants) {
            const bool install = std::find(variants.begin(), variants.end(), variant.name) != variants.end();
            m_app_config->set_variant(vendor_id, model_id, variant.name, install);
        }
        if (!reload(error))
            return false;

        // Select the printer just installed, as the desktop's setup wizard does.
        if (!variants.empty()) {
            for (const Preset& preset : m_bundle->printers.get_presets()) {
                if (preset.is_visible && preset.vendor != nullptr && preset.vendor->id == vendor_id &&
                    preset.config.opt_string("printer_model") == model_id && preset.config.opt_string("printer_variant") == variants.front()) {
                    m_bundle->printers.select_preset_by_name(preset.name, false);
                    select_surface();
                    m_bundle->update_compatible(PresetSelectCompatibleType::Always);
                    m_bundle->update_multi_material_filament_presets();
                    sync_filament_slot();
                    save_selections();
                    break;
                }
            }
        }
        ++m_generation;
    }
    changed();
    return true;
}

void PresetService::local_toggles(DynamicPrintConfig config, json& result) const
{
    std::lock_guard lock(m_mutex);
    process_toggles(*m_bundle, config, result, false);
}

DynamicPrintConfig PresetService::export_config(std::string& printer_type) const
{
    std::lock_guard lock(m_mutex);
    printer_type = m_bundle->printers.get_edited_preset().get_printer_type(m_bundle.get());
    return m_bundle->full_config_secure();
}

DynamicPrintConfig PresetService::full_config() const
{
    std::lock_guard lock(m_mutex);
    return m_bundle->full_config();
}

namespace {

// The "unsaved" member of a select request: what to do with the unsaved changes of the edited preset.
bool parse_unsaved(const json& body, PresetService::Unsaved& unsaved)
{
    if (!body.contains("unsaved"))
        return true;
    if (body["unsaved"] == "discard")
        unsaved = PresetService::Unsaved::Discard;
    else if (body["unsaved"] == "transfer")
        unsaved = PresetService::Unsaved::Transfer;
    else
        return false;
    return true;
}

// A selection refused because the edited preset has unsaved changes: 409, with the changed settings.
HttpResponse unsaved_changes(const std::string& message, const std::vector<std::string>& modified)
{
    return HttpResponse::json(409, json{{"error", "unsaved_changes"}, {"message", message}, {"modified", modified}}.dump());
}

} // namespace

std::string PresetService::export_bundle()
{
    std::lock_guard lock(m_mutex);
    return export_presets(*m_bundle);
}

json PresetService::import_bundle(const std::string& bytes)
{
    namespace fs = boost::filesystem;
    const auto profiles = read_presets(bytes);
    struct Staging {
        fs::path path = fs::temp_directory_path() / fs::unique_path();
        Staging() {
            if (!fs::create_directory(path))
                throw std::runtime_error("Cannot stage presets.");
        }
        ~Staging() {
            boost::system::error_code ec;
            fs::remove_all(path, ec);
        }
    } staging;
    std::vector<std::string> files;
    for (const auto& text : profiles) {
        const auto path = staging.path / (std::to_string(files.size()) + ".json");
        save_string_file(path, text);
        files.push_back(path.string());
    }
    {
        std::lock_guard lock(m_mutex);
        if (m_bundle->filaments.current_is_dirty() || m_bundle->prints.current_is_dirty() || m_bundle->printers.current_is_dirty())
            throw std::runtime_error("Save or discard preset changes before importing.");
        export_selections();
        // Decline one collision at a time. "No to all" also skips subsequent new presets.
        m_bundle->import_presets(files, [](const std::string&) { return 0; }, SUBSTITUTION_RULE, *m_app_config);
        if (!files.empty()) {
            std::string error;
            if (!reload(error))
                throw std::runtime_error(error);
            ++m_generation;
        }
    }
    if (!files.empty())
        changed();
    return {{"imported", files.size()}, {"skipped", profiles.size() - files.size()}};
}

// Keep only selections and overrides per project. Copying PresetBundle would duplicate
// thousands of library profiles per open tab. Access to the working bundle is serialized.
json PresetService::capture() const
{
    const auto& b = *m_bundle;
    json data = {{"slots", b.filament_presets}, {"editing", m_filament_slot}, {"slot_changes", m_slot_changes}};
    auto capture_preset = [&](const char* key, const PresetCollection& presets) {
        const auto& preset = presets.get_edited_preset();
        data[key] = {{"name", preset.name}, {"changes", json::object()}};
        for (const auto& option : presets.current_dirty_options())
            if (preset.config.has(option))
                data[key]["changes"][option] = preset.config.opt_serialize(option);
    };
    capture_preset("printer", b.printers);
    capture_preset("print", b.prints);
    capture_preset("filament", b.filaments);
    for (const auto& key : b.project_config.keys())
        data["project"][key] = b.project_config.opt_serialize(key);
    return data;
}

void PresetService::restore(const json& data)
{
    auto& b = *m_bundle;
    ConfigSubstitutionContext substitutions(SUBSTITUTION_RULE);
    auto apply = [&](DynamicPrintConfig& config, const json& changes) {
        for (const auto& [key, value] : changes.items())
            if (config.has(key))
                config.set_deserialize(key, value.get<std::string>(), substitutions);
    };
    auto select = [&](const char* key, PresetCollection& presets) {
        const auto& entry = data.at(key);
        const auto name = entry.at("name").get<std::string>();
        const auto* preset = presets.find_preset(name);
        if (!preset || !preset->is_visible)
            throw std::invalid_argument("A project preset is no longer installed: " + name);
        presets.select_preset_by_name(name, true);
        apply(presets.get_edited_preset().config, entry.at("changes"));
        presets.update_dirty();
    };
    select("printer", b.printers);
    select("print", b.prints);
    select("filament", b.filaments);
    const auto slots = data.at("slots").get<std::vector<std::string>>();
    if (slots.size() != b.filament_presets.size())
        b.set_num_filaments(unsigned(slots.size()), "");
    b.filament_presets = slots;
    m_slot_changes = data.value("slot_changes", json(nullptr));
    m_filament_slot = data.at("editing").get<size_t>();
    apply(b.project_config, data.at("project"));
    b.update_compatible(PresetSelectCompatibleType::Never);
    b.update_multi_material_filament_presets();
    // A saved matrix may intentionally contain zeroes or the original defaults.
    m_flush.forget();
    m_flush.refresh(b, false);
}

void PresetService::track(const std::string& id, const std::string& source, json saved)
{
    std::lock_guard lock(m_mutex);
    if (saved.is_null() && !source.empty() && m_workspaces.count(source))
        saved = workspace(source);
    if (!source.empty() && !saved.is_null()) {
        // A new document inherits the printer but not an imported project surface.
        const auto preferred = m_app_config->get_printer_setting(saved.at("printer").at("name").get<std::string>(), "curr_bed_type");
        const auto& values = print_config_def.get("curr_bed_type")->enum_values;
        for (size_t i = 0; i < values.size(); ++i)
            if (preferred == std::to_string(i + 1))
                saved["project"]["curr_bed_type"] = values[i];
    }
    m_workspaces[id] = {std::move(saved), generation()};
}

void PresetService::restore_workspace(const std::string& id, const json& data)
{
    std::lock_guard lock(m_mutex);
    activate(id);
    const auto previous = capture();
    try {
        restore(data);
    } catch (...) {
        restore(previous);
        throw;
    }
    ++m_generation;
    m_workspaces[id] = {capture(), generation()};
    changed();
}

void PresetService::forget(const std::string& id)
{
    std::lock_guard lock(m_mutex);
    m_workspaces.erase(id);
    if (m_active == id)
        m_active.clear();
}

json PresetService::workspace(const std::string& id) const
{
    std::lock_guard lock(m_mutex);
    const auto it = m_workspaces.find(id);
    if (it != m_workspaces.end() && !it->second.data.is_null())
        return it->second.data;
    return capture();
}

uint64_t PresetService::generation(const std::string& id) const
{
    std::lock_guard lock(m_mutex);
    const auto it = m_workspaces.find(id);
    return it == m_workspaces.end() || it->second.data.is_null() ? generation() : it->second.version;
}

void PresetService::activate(const std::string& id)
{
    if (id.empty() || id == m_active)
        return;
    auto& target = m_workspaces.at(id);
    if (target.data.is_null())
        target.data = capture();
    else {
        const auto previous = capture();
        try {
            restore(target.data);
        } catch (...) {
            restore(previous);
            throw;
        }
    }
    m_active = id;
}

DynamicPrintConfig PresetService::project_config(const std::string& id, std::string* printer_type)
{
    std::lock_guard lock(m_mutex);
    if (m_workspaces.count(id) && !m_workspaces.at(id).data.is_null())
        activate(id);
    auto result = printer_type ? export_config(*printer_type) : full_config();
    ConfigSubstitutionContext substitutions(SUBSTITUTION_RULE);
    for (const auto& [key, value] : m_slot_changes.items())
        if (result.has(key))
            result.set_deserialize(key, value.get<std::string>(), substitutions);
    return result;
}

json PresetService::project_state(const std::string& id)
{
    std::lock_guard lock(m_mutex);
    if (m_workspaces.count(id) && !m_workspaces.at(id).data.is_null())
        activate(id);
    return state_locked();
}

void PresetService::add_routes(HttpServer& server)
{
    auto route = [&](const char* method, const char* path, HttpServer::Handler handler) {
        server.route(method, path, [this, handler = std::move(handler)](const HttpRequest& req) {
            std::unique_lock lock(m_mutex);
            if (!req.project_id.empty() && !m_workspaces.count(req.project_id))
                return HttpResponse::error(404, "not_found", "Reopen the project.");
            try {
                activate(req.project_id);
            } catch (const std::exception& e) {
                return HttpResponse::error(409, "missing_preset", e.what());
            }
            const auto before = generation();
            const bool editing = req.method != "GET" && !req.project_id.empty();
            auto old = editing ? capture() : json(nullptr);
            auto response = handler(req);
            if (before != generation() && !m_active.empty()) {
                auto next = capture();
                if (editing && !m_slot_changes.empty()) {
                    if (old["slots"] != next["slots"] || old["printer"]["name"] != next["printer"]["name"])
                        m_slot_changes.clear();
                    else if (old["editing"] == next["editing"] && old["filament"] != next["filament"]) {
                        auto merged = project_config(m_active);
                        const auto& edited = m_bundle->filaments.get_edited_preset().config;
                        for (auto& [key, value] : m_slot_changes.items()) {
                            if (next["filament"]["changes"].value(key, "") == old["filament"]["changes"].value(key, ""))
                                continue;
                            auto* values = dynamic_cast<ConfigOptionVectorBase*>(merged.option(key));
                            if (values && m_filament_slot < values->size() && edited.has(key)) {
                                values->set_at(edited.option(key), m_filament_slot, 0);
                                value = merged.opt_serialize(key);
                            }
                        }
                    }
                    next["slot_changes"] = m_slot_changes;
                }
                m_workspaces[m_active] = {next, generation()};
                // Project history takes its own lock. Never call it under the preset lock.
                lock.unlock();
                if (editing && old != next && on_edit)
                    on_edit(req.project_id, std::move(old));
            }
            return response;
        });
    };
    route("GET", "/api/v1/presets", [this](const HttpRequest&) { return HttpResponse::json(200, state().dump()); });

    route("PUT", "/api/v1/presets/bed", [this](const HttpRequest& req) {
        const auto body = json::parse(req.body, nullptr, false);
        if (!body.is_object() || !body.contains("surface") || !body["surface"].is_string())
            return HttpResponse::error(400, "invalid", "Choose a plate type.");
        const auto& printer = m_bundle->printers.get_selected_preset_name();
        if (!body.contains("printer") || body["printer"] != printer)
            return HttpResponse::error(409, "stale", "The selected printer changed.");
        const auto surface = body.at("surface").get<std::string>();
        if (!supports_surface(surface_choices(*m_bundle), surface))
            return HttpResponse::error(422, "invalid_surface", "Choose a supported plate type.");
        auto& config = m_bundle->project_config;
        ConfigSubstitutionContext substitutions(SUBSTITUTION_RULE);
        config.set_deserialize("curr_bed_type", surface, substitutions);
        const auto bed = config.opt_enum<BedType>("curr_bed_type");
        m_app_config->set_printer_setting(printer, "curr_bed_type", std::to_string(int(bed)));
        save_selections();
        ++m_generation;
        changed();
        return HttpResponse::json(200, state_locked().dump());
    });

    auto flush = [this](const HttpRequest& req) {
        auto& bundle = *m_bundle;
        auto& config = bundle.project_config;
        const auto* mode = config.option<ConfigOptionEnum<PrimeVolumeMode>>("prime_volume_mode");
        const bool fast = mode && mode->value == PrimeVolumeMode::pvmFast && config.has("flush_multiplier_fast");
        auto& multipliers = config.option<ConfigOptionFloats>(fast ? "flush_multiplier_fast" : "flush_multiplier")->values;
        auto& matrix = config.option<ConfigOptionFloats>("flush_volumes_matrix")->values;
        const auto slots = bundle.physical_filament_config_indices();
        const size_t count = bundle.filament_presets.size();
        const size_t nozzles = bundle.get_printer_extruder_count();
        if (slots.size() < 2 || !nozzles || matrix.size() != count * count * nozzles)
            return HttpResponse::error(422, "layout", "Choose at least two physical filaments.");
        const auto version = generation(req.project_id);
        if (req.method == "GET") {
            auto factors = multipliers;
            factors.resize(nozzles, 1.);
            return HttpResponse::json(200, json{{"version", version}, {"project", req.project_id},
                {"slots", slots}, {"colors", state_locked()["filament"]["colors"]}, {"multipliers", factors},
                {"matrix", matrix}, {"calculated", m_flush.calculate(bundle)}, {"fast", fast}}.dump());
        }
        const auto body = json::parse(req.body, nullptr, false);
        if (!body.is_object() || !body.contains("version") || body["version"] != version ||
            !body.contains("project") || body["project"] != req.project_id)
            return HttpResponse::error(409, "stale", "Settings changed. Reopen Flushing volumes.");
        const auto invalid = HttpResponse::error(422, "invalid_flush", "Check flushing volumes and multipliers.");
        if (!body.contains("matrix") || !body["matrix"].is_array() || body["matrix"].size() != matrix.size() ||
            !body.contains("multipliers") || !body["multipliers"].is_array() || body["multipliers"].size() != nozzles)
            return invalid;
        // Only physical transitions are editable. Keep virtual slots in their original positions.
        auto next = matrix;
        std::vector<double> factors;
        for (size_t nozzle = 0; nozzle < nozzles; ++nozzle) {
            const auto& factor = body["multipliers"][nozzle];
            if (!factor.is_number() || factor < 0 || factor > 3)
                return invalid;
            factors.push_back(factor.get<double>());
            for (size_t from : slots)
                for (size_t to : slots) {
                    const size_t index = (nozzle * count + from) * count + to;
                    const auto& value = body["matrix"][index];
                    if (!value.is_number() || value < 0 || value > g_max_flush_volume || (from == to && value != 0))
                        return invalid;
                    next[index] = value.get<double>();
                }
        }
        if (next != matrix || factors != multipliers) {
            matrix = std::move(next);
            multipliers = std::move(factors);
            save_selections();
            ++m_generation;
            changed();
        }
        return HttpResponse::json(200, state_locked().dump());
    };
    route("GET", "/api/v1/presets/flush", flush);
    route("PUT", "/api/v1/presets/flush", flush);

    route("POST", "/api/v1/presets/bed-assets/{asset}", [](const HttpRequest& req) {
        try {
            return HttpResponse::json(200, json{{"name", store_bed_asset(req.params.at("asset"), req.body)}}.dump());
        } catch (const std::exception& e) {
            return HttpResponse::error(422, "asset_failed", e.what());
        }
    });
    route("GET", "/api/v1/presets/bed-assets/{asset}", [](const HttpRequest& req) {
        try {
            const auto& name = req.params.at("asset");
            auto data = read_bed_asset(name);
            const auto ext = name.substr(65);
            return HttpResponse{200, ext == "png" ? "image/png" : ext == "svg" ? "image/svg+xml" : "model/stl",
                                std::move(data), {{"Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; sandbox"},
                                                  {"X-Content-Type-Options", "nosniff"}}};
        } catch (const std::exception&) {
            return HttpResponse::error(404, "not_found", "Bed asset unavailable.");
        }
    });

    route("POST", "/api/v1/presets/migrate-filaments", [this](const HttpRequest& req) {
        const auto body = json::parse(req.body, nullptr, false);
        if (!body.is_object())
            return HttpResponse::error(400, "bad_request", "Expected a migration request.");
        const auto legacy = m_bundle->legacy_user_filament_presets();
        json preview = json::array();
        for (const auto& preset : legacy)
            preview.push_back({{"preset", preset.preset}, {"parent", preset.parent}, {"printers", preset.printers}});
        json result{{"profiles", preview}, {"failed", json::array()}};
        if (!body.contains("confirm") || legacy.empty())
            return HttpResponse::json(200, result.dump());
        // Only migrate server-discovered files and exactly the compatibility changes reviewed.
        if (body["confirm"] != preview)
            return HttpResponse::error(409, "stale", "Filament profiles changed. Review them again.");
        const auto migration = m_bundle->migrate_legacy_user_filament_presets(legacy);
        if (migration.backup.empty() || !migration.locked)
            return HttpResponse::error(409, "migration_failed", "Cannot back up or lock the user presets.");
        result["backup"] = boost::filesystem::path(migration.backup).filename().string();
        result["failed"] = migration.failed;
        m_bundle->update_compatible(PresetSelectCompatibleType::Never);
        ++m_generation;
        changed();
        return HttpResponse::json(200, result.dump());
    });

    route("GET", "/api/v1/presets/bundle", [this](const HttpRequest&) {
        try {
            return HttpResponse{200, "application/zip", export_bundle(), {{"Content-Disposition", "attachment; filename=orca-presets.zip"}}};
        } catch (const std::exception& e) {
            return HttpResponse::error(422, "export_failed", e.what());
        }
    });
    route("POST", "/api/v1/presets/bundle", [this](const HttpRequest& req) {
        try {
            return HttpResponse::json(200, import_bundle(req.body).dump());
        } catch (const std::exception& e) {
            return HttpResponse::error(422, "import_failed", e.what());
        }
    });

    route("POST", "/api/v1/presets/select", [this](const HttpRequest& req) {
        const json body = json::parse(req.body, nullptr, false);
        if (!body.is_object() || !body.contains("type") || !body["type"].is_string() || !body.contains("name") || !body["name"].is_string())
            return HttpResponse::error(400, "bad_request", "Expected {\"type\", \"name\", \"slot\"?}.");
        size_t slot = 0;
        if (body.contains("slot")) {
            if (!body["slot"].is_number_integer() || body["slot"].get<long long>() < 0)
                return HttpResponse::error(400, "bad_request", "\"slot\" is the filament slot's index.");
            slot = body["slot"].get<size_t>();
        }
        Unsaved unsaved = Unsaved::Refuse;
        if (!parse_unsaved(body, unsaved))
            return HttpResponse::error(400, "bad_request", "\"unsaved\" is \"discard\" or \"transfer\".");
        std::vector<std::string> modified;
        std::string              error;
        if (!select(body["type"].get<std::string>(), body["name"].get<std::string>(), slot, error, unsaved, &modified))
            return modified.empty() ? HttpResponse::error(422, "invalid_preset", error) : unsaved_changes(error, modified);
        return HttpResponse::json(200, state().dump());
    });

    route("GET", "/api/v1/presets/filaments/catalog", [this](const HttpRequest&) {
        std::lock_guard lock(m_mutex);
        const auto& b = *m_bundle;
        json entries = json::array();
        for (const auto& preset : b.filaments.get_presets()) {
            if (!preset.is_system || preset.is_default || !preset.is_compatible)
                continue;
            const auto* types = preset.config.option<ConfigOptionStrings>("filament_type");
            entries.push_back({{"name", preset.name}, {"label", preset.alias.empty() ? preset.name : preset.alias},
                               {"vendor", vendor_of(preset)}, {"enabled", preset.is_visible},
                               {"material", types && !types->values.empty() ? types->values.front() : ""}});
        }
        return HttpResponse::json(200, json{{"generation", generation()}, {"presets", entries}}.dump());
    });

    route("PUT", "/api/v1/presets/filaments/catalog", [this](const HttpRequest& req) {
        const auto body = json::parse(req.body, nullptr, false);
        if (!body.contains("changes") || !body.at("changes").is_object() || !body.contains("generation"))
            return HttpResponse::error(400, "bad_request", "Expected filament visibility changes.");
        {
            std::lock_guard lock(m_mutex);
            auto& b = *m_bundle;
            if (body.at("generation") != generation())
                return HttpResponse::error(409, "stale", "Presets changed. Reopen the filament list.");
            std::vector<std::pair<Preset*, bool>> updates;
            for (const auto& [name, enabled] : body.at("changes").items()) {
                auto* preset = b.filaments.find_preset(name, false, true);
                if (!enabled.is_boolean() || !preset || preset->name != name || !preset->is_system ||
                    preset->is_default || !preset->is_compatible)
                    return HttpResponse::error(400, "bad_request", "Choose compatible built-in filaments.");
                if (!enabled.get<bool>() && (name == b.filaments.get_selected_preset_name() ||
                    std::find(b.filament_presets.begin(), b.filament_presets.end(), name) != b.filament_presets.end()))
                    return HttpResponse::error(409, "in_use", "Reassign this filament before hiding it.");
                if (!enabled.get<bool>() && used_elsewhere("filament", name))
                    return HttpResponse::error(409, "in_use", "Another project uses this filament.");
                updates.emplace_back(preset, enabled.get<bool>());
            }
            // Keep other printers' installed presets and all current slot assignments.
            const auto& section = AppConfig::SECTION_FILAMENTS;
            std::map<std::string, std::string> installed;
            if (m_app_config->has_section(section))
                installed = m_app_config->get_section(section);
            for (const auto& [preset, enabled] : updates) {
                for (const auto& old : preset->renamed_from)
                    installed.erase(old);
                if (enabled)
                    installed[preset->name] = "true";
                else
                    installed.erase(preset->name);
                preset->is_visible = enabled;
            }
            m_app_config->set_section(section, installed);
            save_selections();
            ++m_generation;
        }
        changed();
        return HttpResponse::json(200, state().dump());
    });

    // Validate the entire tray assignment before changing anything. Never drop a
    // slot here: object and painted facet assignments refer to its one-based index.
    route("PUT", "/api/v1/presets/filaments/assign", [this](const HttpRequest& req) {
        const auto body = json::parse(req.body, nullptr, false);
        const auto invalid = HttpResponse::error(422, "invalid_filament", "Check the selected materials and colours.");
        if (!body.is_object() || !body.contains("slots") || !body["slots"].is_array())
            return invalid;
        {
            std::lock_guard lock(m_mutex);
            auto& bundle = *m_bundle;
            const auto& slots = body["slots"];
            if (slots.empty() || slots.size() > MAXIMUM_EXTRUDER_NUMBER || slots.size() < bundle.filament_presets.size())
                return invalid;
            const auto current = state_locked().at("filament");
            if (!body.contains("selected") || body["selected"] != current["selected"] ||
                !body.contains("colors") || body["colors"] != current["colors"])
                return HttpResponse::error(409, "stale", "Filaments changed. Reopen the filament assignments.");
            for (size_t i = 0; i < slots.size(); ++i) {
                const auto& slot = slots[i];
                if (!slot.is_object() || !slot.contains("name") || !slot["name"].is_string() ||
                    !slot.contains("color") || !slot["color"].is_string())
                    return invalid;
                const auto color = slot["color"].get<std::string>();
                if (!valid_filament_color(color))
                    return invalid;
                const auto name = slot["name"].get<std::string>();
                if (i < bundle.filament_presets.size() && name == bundle.filament_presets[i])
                    continue;
                const auto* preset = bundle.filaments.find_preset(name);
                if (!preset || !preset->is_visible || !preset->is_compatible)
                    return invalid;
                if (i == m_filament_slot && bundle.filaments.current_is_dirty())
                    return HttpResponse::error(409, "unsaved_changes", "Save or discard filament edits first.");
            }
            if (slots.size() != bundle.filament_presets.size())
                bundle.set_num_filaments(unsigned(slots.size()), slots.back()["color"].get<std::string>());
            auto& colors = bundle.project_config.option<ConfigOptionStrings>("filament_colour")->values;
            auto& multi = bundle.project_config.option<ConfigOptionStrings>("filament_multi_colour")->values;
            colors.resize(slots.size());
            multi.resize(slots.size());
            for (size_t i = 0; i < slots.size(); ++i) {
                bundle.set_filament_preset(i, slots[i]["name"].get<std::string>());
                if (colors[i] != slots[i]["color"])
                    multi[i] = colors[i] = slots[i]["color"].get<std::string>();
            }
            sync_filament_slot();
            save_selections();
            ++m_generation;
        }
        changed();
        return HttpResponse::json(200, state().dump());
    });

    route("PUT", "/api/v1/presets/filaments", [this](const HttpRequest& req) {
        const json body = json::parse(req.body, nullptr, false);
        if (!body.is_object() || !body.contains("count") || !body["count"].is_number_integer() || body["count"].get<long long>() < 1 ||
            (body.contains("colour") && !body["colour"].is_string()))
            return HttpResponse::error(400, "bad_request", "Expected {\"count\", \"colour\"?}.");
        std::string error;
        if (!set_filament_count(body["count"].get<size_t>(), body.value("colour", std::string()), error))
            return HttpResponse::error(422, "invalid_count", error);
        return HttpResponse::json(200, state().dump());
    });

    route("POST", "/api/v1/presets/variant", [this](const HttpRequest& req) {
        const json body = json::parse(req.body, nullptr, false);
        if (!body.is_object() || !body.contains("variant") || !body["variant"].is_string())
            return HttpResponse::error(400, "bad_request", "Expected {\"variant\"}.");
        Unsaved unsaved = Unsaved::Refuse;
        if (!parse_unsaved(body, unsaved))
            return HttpResponse::error(400, "bad_request", "\"unsaved\" is \"discard\" or \"transfer\".");
        std::vector<std::string> modified;
        std::string              error;
        if (!select_variant(body["variant"].get<std::string>(), error, unsaved, &modified))
            return modified.empty() ? HttpResponse::error(422, "invalid_variant", error) : unsaved_changes(error, modified);
        return HttpResponse::json(200, state().dump());
    });

    route("GET", "/api/v1/presets/{type}/config", [this](const HttpRequest& req) {
        json        out;
        std::string error;
        if (!edited_config(req.params.at("type"), out, error))
            return HttpResponse::error(404, "not_found", error);
        return HttpResponse::json(200, out.dump());
    });

    route("PATCH", "/api/v1/presets/{type}/config", [this](const HttpRequest& req) {
        const json body = json::parse(req.body, nullptr, false);
        if (!body.is_object() || !body.contains("changes"))
            return HttpResponse::error(400, "bad_request", "Expected {\"changes\": [{\"key\", \"value\", \"index\"?}]}.");
        std::string error;
        json question;
        if (!edit_config(req.params.at("type"), body["changes"], error, body, &question)) {
            if (!question.is_null())
                return HttpResponse::json(409, question.dump());
            return HttpResponse::error(422, "invalid_value", error);
        }
        json out;
        edited_config(req.params.at("type"), out, error);
        return HttpResponse::json(200, out.dump());
    });

    route("POST", "/api/v1/presets/{type}/compare", [this](const HttpRequest& req) {
        const json body = json::parse(req.body, nullptr, false);
        if (!body.contains("name") || !body["name"].is_string())
            return HttpResponse::error(400, "bad_request", "Expected a preset name.");
        std::lock_guard lock(m_mutex);
        auto* presets = editable_collection(*m_bundle, req.params.at("type"));
        // real=true retrieves the saved version even for the active preset.
        const auto* saved = presets ? presets->find_preset(body.at("name").get<std::string>(), false, true) : nullptr;
        if (!saved)
            return HttpResponse::error(404, "not_found", "Unknown preset.");
        const Preset* target = &presets->get_edited_preset();
        if (body.contains("target")) {
            if (!body.at("target").is_string())
                return HttpResponse::error(400, "bad_request", "Expected a preset name.");
            target = presets->find_preset(body.at("target").get<std::string>(), false, true);
            if (!target)
                return HttpResponse::error(404, "not_found", "Unknown preset.");
        }
        const auto& edited = target->config;
        json rows = json::array();
        for (const auto& key : edited.keys()) {
            const auto before = saved->config.has(key) ? saved->config.opt_serialize(key) : std::string();
            const auto after = edited.opt_serialize(key);
            if (before != after)
                rows.push_back({{"key", key}, {"saved", before}, {"edited", after}});
        }
        return HttpResponse::json(200, rows.dump());
    });

    route("POST", "/api/v1/presets/{type}/check-name", [this](const HttpRequest& req) {
        const json body = json::parse(req.body, nullptr, false);
        if (!body.is_object() || !body.contains("name") || !body["name"].is_string())
            return HttpResponse::error(400, "bad_request", "Expected {\"name\"}.");
        json        out;
        std::string error;
        if (!check_name(req.params.at("type"), body["name"].get<std::string>(), out, error))
            return HttpResponse::error(404, "not_found", error);
        return HttpResponse::json(200, out.dump());
    });

    route("POST", "/api/v1/presets/{type}/save", [this](const HttpRequest& req) {
        const json body = req.body.empty() ? json::object() : json::parse(req.body, nullptr, false);
        if (!body.is_object() || (body.contains("name") && !body["name"].is_string()) || (body.contains("detach") && !body["detach"].is_boolean()) ||
            (body.contains("rename_from") && (!body["rename_from"].is_string() || body["rename_from"] == "")))
            return HttpResponse::error(400, "bad_request", "Expected {\"name\"?, \"detach\"?}.");
        const std::string type = req.params.at("type");
        std::string       error;
        if (!save_preset(type, body.value("name", std::string()), body.value("detach", false), error, body.value("rename_from", std::string())))
            return HttpResponse::error(type == "print" || type == "printer" || type == "filament" ? 422 : 404, "invalid_name", error);
        return HttpResponse::json(200, state().dump());
    });

    route("POST", "/api/v1/presets/{type}/discard", [this](const HttpRequest& req) {
        std::string error;
        if (!discard_changes(req.params.at("type"), error))
            return HttpResponse::error(404, "not_found", error);
        return HttpResponse::json(200, state().dump());
    });

    route("POST", "/api/v1/presets/{type}/delete", [this](const HttpRequest& req) {
        const json body = json::parse(req.body, nullptr, false);
        if (!body.is_object() || !body.contains("name") || !body["name"].is_string())
            return HttpResponse::error(400, "bad_request", "Expected {\"name\"}.");
        const std::string        type = req.params.at("type");
        std::vector<std::string> blocking;
        std::string              blocking_reason;
        std::string              error;
        if (!delete_preset(type, body["name"].get<std::string>(), error, &blocking, &blocking_reason)) {
            if (type != "print" && type != "printer")
                return HttpResponse::error(404, "not_found", error);
            if (blocking.empty())
                return HttpResponse::error(422, "invalid_preset", error);
            return HttpResponse::json(409, json{{"error", "preset_in_use"},
                                                {"reason", blocking_reason},
                                                {"message", error},
                                                {"presets", blocking}}
                                               .dump());
        }
        return HttpResponse::json(200, state().dump());
    });

    route("GET", "/api/v1/printers/cover/{vendor}/{model}", [this](const HttpRequest& req) {
        std::string path;
        {
            std::lock_guard lock(m_mutex);
            path = cover_path(req.params.at("vendor"), req.params.at("model"));
        }
        std::string png;
        try {
            if (!path.empty())
                load_string_file(boost::filesystem::path(path), png);
        } catch (const std::exception& ex) {
            BOOST_LOG_TRIVIAL(error) << "Cannot read " << path << ": " << ex.what();
        }
        if (png.empty())
            return HttpResponse::error(404, "not_found", "The printer model has no picture.");
        HttpResponse response{200, "image/png", std::move(png), {}};
        response.headers.emplace_back("Cache-Control", "public, max-age=86400");
        return response;
    });

    route("GET", "/api/v1/printers/catalog", [this](const HttpRequest&) { return HttpResponse::json(200, catalog().dump()); });

    route("PUT", "/api/v1/printers/catalog/{vendor}/{model}", [this](const HttpRequest& req) {
        const json body = json::parse(req.body, nullptr, false);
        if (!body.is_object() || !body.contains("installed") || !body["installed"].is_array())
            return HttpResponse::error(400, "bad_request", "Expected {\"installed\": [variant, ...]}.");
        std::vector<std::string> variants;
        for (const json& v : body["installed"]) {
            if (!v.is_string())
                return HttpResponse::error(400, "bad_request", "\"installed\" lists variant names.");
            variants.push_back(v.get<std::string>());
        }
        std::string error;
        if (!set_installed_variants(req.params.at("vendor"), req.params.at("model"), variants, error))
            return HttpResponse::error(422, "invalid_printer", error);
        return HttpResponse::json(200, state().dump());
    });
}

}} // namespace Slic3r::Web
