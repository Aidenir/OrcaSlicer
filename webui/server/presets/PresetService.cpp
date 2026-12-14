#include "PresetService.hpp"

#include "InstalledVendors.hpp"
#include "events/EventBus.hpp"
#include "http/HttpServer.hpp"

#include "libslic3r/AppConfig.hpp"
#include "libslic3r/Config.hpp"
#include "libslic3r/Point.hpp"
#include "libslic3r/Preset.hpp"
#include "libslic3r/PresetBundle.hpp"
#include "libslic3r/PrintConfig.hpp"
#include "libslic3r/Thread.hpp"
#include "libslic3r/Utils.hpp"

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
#include <memory>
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

const char* const EDITABLE_TYPES = "\"print\" or \"printer\"";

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
    save_selections();
    return true;
}

void PresetService::save_selections()
{
    m_bundle->export_selections(*m_app_config);
    try {
        ConfigThread::run([this] { m_app_config->save(); });
    } catch (const std::exception& ex) {
        BOOST_LOG_TRIVIAL(error) << "Cannot save " << m_app_config->config_path() << ": " << ex.what();
    }
}

void PresetService::changed()
{
    ++m_generation;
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
    for (const std::string& name : b.filament_presets)
        filament_colors.push_back(filament_color(b.filaments, name));

    const DynamicPrintConfig& printer = b.printers.get_edited_preset().config;
    const auto*               height  = printer.option<ConfigOptionFloat>("printable_height");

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
              {"dirty", b.filaments.current_is_dirty()},
              {"presets", preset_list(b.filaments, true)}}},
            {"bed",
             {{"area", points(printer.option<ConfigOptionPoints>("printable_area"))},
              {"exclude", points(printer.option<ConfigOptionPoints>("bed_exclude_area"))},
              {"height", height != nullptr ? height->value : 0.}}}};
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
                model = {{"vendor", vendor.id}, {"id", model_id}, {"name", m.name}, {"cover", !cover_path(vendor.id, model_id).empty()}};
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

bool PresetService::select_variant(const std::string& variant, std::string& error)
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
        preset->is_visible = true;
        b.printers.select_preset_by_name(preset->name, false);
        b.update_compatible(PresetSelectCompatibleType::Always);
        b.update_multi_material_filament_presets();
        save_selections();
    }
    changed();
    return true;
}

namespace {

PresetCollection* editable_collection(PresetBundle& bundle, const std::string& type)
{
    if (type == "print")
        return &bundle.prints;
    if (type == "printer")
        return &bundle.printers;
    return nullptr;
}

} // namespace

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
    return true;
}

bool PresetService::edit_config(const std::string& type, const json& changes, std::string& error)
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
        presets->get_edited_preset().config = std::move(config);
        presets->update_dirty();
        if (type == "printer")
            m_bundle->update_compatible(PresetSelectCompatibleType::Never);
    }
    changed();
    return true;
}

bool PresetService::select(const std::string& type, const std::string& name, size_t slot, std::string& error)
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
            b.printers.select_preset_by_name(name, false);
            // As the desktop's plater does when the printer changes: keep the process and filaments that
            // suit the new printer, replace the others.
            b.update_compatible(PresetSelectCompatibleType::Always);
            b.update_multi_material_filament_presets();
        } else if (type == "print") {
            const Preset* preset = b.prints.find_preset(name);
            if (preset == nullptr || !preset->is_visible || !preset->is_compatible) {
                error = "No process preset \"" + name + "\" for this printer.";
                return false;
            }
            b.prints.select_preset_by_name(name, false);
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
            b.set_filament_preset(slot, name);
            if (slot == 0)
                b.filaments.select_preset_by_name(name, false);
        } else {
            error = "Unknown preset type \"" + type + "\".";
            return false;
        }
        save_selections();
    }
    changed();
    return true;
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

        m_bundle->export_selections(*m_app_config);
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
                    m_bundle->update_compatible(PresetSelectCompatibleType::Always);
                    m_bundle->update_multi_material_filament_presets();
                    save_selections();
                    break;
                }
            }
        }
    }
    changed();
    return true;
}

DynamicPrintConfig PresetService::full_config() const
{
    std::lock_guard lock(m_mutex);
    return m_bundle->full_config();
}

void PresetService::add_routes(HttpServer& server)
{
    server.route("GET", "/api/v1/presets", [this](const HttpRequest&) { return HttpResponse::json(200, state().dump()); });

    server.route("POST", "/api/v1/presets/select", [this](const HttpRequest& req) {
        const json body = json::parse(req.body, nullptr, false);
        if (!body.is_object() || !body.contains("type") || !body["type"].is_string() || !body.contains("name") || !body["name"].is_string())
            return HttpResponse::error(400, "bad_request", "Expected {\"type\", \"name\", \"slot\"?}.");
        size_t slot = 0;
        if (body.contains("slot")) {
            if (!body["slot"].is_number_unsigned())
                return HttpResponse::error(400, "bad_request", "\"slot\" is the filament slot's index.");
            slot = body["slot"].get<size_t>();
        }
        std::string error;
        if (!select(body["type"].get<std::string>(), body["name"].get<std::string>(), slot, error))
            return HttpResponse::error(422, "invalid_preset", error);
        return HttpResponse::json(200, state().dump());
    });

    server.route("POST", "/api/v1/presets/variant", [this](const HttpRequest& req) {
        const json body = json::parse(req.body, nullptr, false);
        if (!body.is_object() || !body.contains("variant") || !body["variant"].is_string())
            return HttpResponse::error(400, "bad_request", "Expected {\"variant\"}.");
        std::string error;
        if (!select_variant(body["variant"].get<std::string>(), error))
            return HttpResponse::error(422, "invalid_variant", error);
        return HttpResponse::json(200, state().dump());
    });

    server.route("GET", "/api/v1/presets/{type}/config", [this](const HttpRequest& req) {
        json        out;
        std::string error;
        if (!edited_config(req.params.at("type"), out, error))
            return HttpResponse::error(404, "not_found", error);
        return HttpResponse::json(200, out.dump());
    });

    server.route("PATCH", "/api/v1/presets/{type}/config", [this](const HttpRequest& req) {
        const json body = json::parse(req.body, nullptr, false);
        if (!body.is_object() || !body.contains("changes"))
            return HttpResponse::error(400, "bad_request", "Expected {\"changes\": [{\"key\", \"value\", \"index\"?}]}.");
        std::string error;
        if (!edit_config(req.params.at("type"), body["changes"], error))
            return HttpResponse::error(422, "invalid_value", error);
        json out;
        edited_config(req.params.at("type"), out, error);
        return HttpResponse::json(200, out.dump());
    });

    server.route("GET", "/api/v1/printers/cover/{vendor}/{model}", [this](const HttpRequest& req) {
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

    server.route("GET", "/api/v1/printers/catalog", [this](const HttpRequest&) { return HttpResponse::json(200, catalog().dump()); });

    server.route("PUT", "/api/v1/printers/catalog/{vendor}/{model}", [this](const HttpRequest& req) {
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
