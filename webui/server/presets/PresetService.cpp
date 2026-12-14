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

#include <boost/log/trivial.hpp>

#include <algorithm>
#include <condition_variable>
#include <deque>
#include <exception>
#include <functional>
#include <future>
#include <mutex>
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

    return {{"printer", {{"selected", b.printers.get_selected_preset_name()}, {"presets", preset_list(b.printers, false)}}},
            {"print", {{"selected", b.prints.get_selected_preset_name()}, {"presets", preset_list(b.prints, true)}}},
            {"filament", {{"selected", b.filament_presets}, {"colors", filament_colors}, {"presets", preset_list(b.filaments, true)}}},
            {"bed",
             {{"area", points(printer.option<ConfigOptionPoints>("printable_area"))},
              {"exclude", points(printer.option<ConfigOptionPoints>("bed_exclude_area"))},
              {"height", height != nullptr ? height->value : 0.}}}};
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
