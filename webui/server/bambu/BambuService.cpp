#include "BambuService.hpp"
#include "events/EventBus.hpp"

#include <fstream>
#include <map>
#include <set>
#include <stdexcept>

namespace Slic3r { namespace Web {

using nlohmann::json;

BambuService::BambuService(EventBus& events, const std::filesystem::path& resources)
    : m_events(events), m_models(bambu_models(resources))
{}

void BambuService::add_routes(HttpServer& server)
{
    server.route("GET", "/api/v1/bambu/models", [this](const HttpRequest&) {
        auto list = json::array();
        for (const auto& model : m_models.items())
            list.push_back({{"model_id", model.key()}, {"display_name", model.value().at("00.00.00.00").at("display_name")}});
        return HttpResponse::json(200, list.dump());
    });
    server.route("GET", "/api/v1/bambu/models/{model}", [this](const HttpRequest& req) {
        const auto it = m_models.find(req.params.at("model"));
        if (it == m_models.end())
            return HttpResponse::error(404, "unknown_model", "Unknown Bambu printer model.");
        return HttpResponse::json(200, it->dump());
    });
    server.route("GET", "/api/v1/bambu/devices", [this](const HttpRequest&) {
        std::lock_guard<std::mutex> lock(m_mutex);
        return HttpResponse::json(200, (m_device.is_null() ? json::array() : json::array({m_device})).dump());
    });
}

// The replay has no firmware version, so only advertise the model baseline.
static json print_options(const json& profile)
{
    const auto& print = profile.at("00.00.00.00").at("print");
    const auto modes = [](int level) {
        auto values = json::array({"off"});
        if (level >= 1)
            values.push_back("on");
        if (level >= 2)
            values.push_back("auto");
        return values;
    };
    const int flow = !print.value("support_flow_calibration", false) ? 0 :
                     print.value("support_auto_flow_calibration", false) ? 2 : 1;
    return {{"bed_leveling", modes(print.value("support_bed_leveling", 0))},
            {"flow_calibration", modes(flow)}, {"timelapse", print.value("support_timelapse", false)}};
}

// SelectMachine.cpp: PrintOption::getValueInt and set_print_config.
// Keep this a partial PrintParams for rehearsal only. No transport or credentials.
static json rehearsal_params(const json& supported, const json& options)
{
    if (!options.is_object())
        throw std::invalid_argument("Expected print options.");
    for (const auto& field : options.items())
        if (!supported.contains(field.key()))
            throw std::invalid_argument("Unknown print option.");
    auto mode = [&](const char* name) {
        const auto value = options.value(name, std::string("off"));
        for (const auto& allowed : supported.at(name))
            if (allowed == value)
                return value == "auto" ? 2 : value == "on" ? 1 : 0;
        throw std::invalid_argument("This printer does not support the selected calibration mode.");
    };
    const int bed = mode("bed_leveling");
    const int flow = mode("flow_calibration");
    const bool timelapse = options.value("timelapse", false);
    if (timelapse && !supported.at("timelapse").get<bool>())
        throw std::invalid_argument("This printer does not support timelapse.");
    return {{"task_use_ams", true}, {"task_bed_leveling", bed == 1}, {"auto_bed_leveling", bed},
            {"task_flow_cali", flow == 1}, {"auto_flow_cali", flow}, {"task_record_timelapse", timelapse}};
}

json BambuService::check_mapping(const json& plan, const json& request)
{
    std::lock_guard<std::mutex> lock(m_mutex);
    if (m_device.is_null() || !m_device.at("simulated").get<bool>() || request.at("device") != m_device.at("id") ||
        plan.at("model_id") != m_device.at("model_id"))
        throw std::invalid_argument("Select the matching printer profile and slice again.");
    const auto& state = m_device.at("state");
    if (!state.contains("slots") || state.at("slots") != request.at("slots"))
        throw std::invalid_argument("The AMS inventory changed. Review the slots again.");
    const auto& mapping = request.at("mapping");
    if (!mapping.is_object() || plan.at("items").empty())
        throw std::invalid_argument("No filament mapping to check.");

    std::map<int, std::string> loaded;
    for (const auto& slot : state.at("slots"))
        if (slot.value("remaining", 100) != 0)
            loaded.emplace(slot.at("slot").get<int>(), slot.at("type").get<std::string>());

    auto params = rehearsal_params(m_device.at("print_options"), request.value("options", json::object()));
    auto plates = json::array();
    for (const auto& item : plan.at("items")) {
        if (item.contains("issue") || !item.contains("materials") || item.at("materials").empty())
            throw std::invalid_argument("Slice every selected plate before checking the AMS.");
        std::set<int> used;
        std::vector<int> slots;
        for (const auto& material : item.at("materials")) {
            const auto filament = material.at("filament").get<size_t>();
            const auto key = std::to_string(filament);
            if (!mapping.contains(key) || !mapping.at(key).is_number_integer() ||
                mapping.at(key) < 0 || mapping.at(key) > 1015)
                throw std::invalid_argument("Choose an AMS slot for each filament.");
            const int slot = mapping.at(key).get<int>();
            const auto spool = loaded.find(slot);
            if (spool == loaded.end() || material.at("type") != spool->second)
                throw std::invalid_argument("The selected spool is empty or incompatible.");
            if (!used.insert(slot).second)
                throw std::invalid_argument("Choose a different slot for each filament on this plate.");
            if (filament >= slots.size())
                slots.resize(filament + 1, -1);
            slots[filament] = slot;
        }
        // PrintJob and the exported archive use one-based plate numbers.
        params["plate"] = item.at("plate");
        params["plate_index"] = item.at("plate").get<int>() + 1;
        params["ams_mapping"] = slots;
        plates.push_back(params);
    }
    return {{"simulated", true}, {"plates", plates}};
}

void BambuService::load_replay(const std::filesystem::path& file)
{
    std::ifstream in(file);
    const auto fixture = json::parse(in, nullptr, false);
    if (!fixture.contains("model_id") || !fixture.at("model_id").is_string() ||
        !m_models.contains(fixture.at("model_id").get<std::string>()) ||
        !fixture.contains("reports") || !fixture.at("reports").is_array() || fixture.at("reports").empty())
        throw std::invalid_argument("Expected a known model_id and a non-empty reports array.");
    json frames = json::array();
    for (const auto& report : fixture.at("reports")) {
        auto patch = bambu_status_patch(report);
        if (patch.empty())
            throw std::invalid_argument("Expected print.push_status with recognized fields.");
        frames.push_back(std::move(patch));
    }
    std::lock_guard<std::mutex> lock(m_mutex);
    m_device = {{"id", "replay"}, {"simulated", true}, {"model_id", fixture.at("model_id")},
                {"print_options", print_options(m_models.at(fixture.at("model_id").get<std::string>()))},
                {"state", json::object()}, {"revision", 0}};
    m_frames = std::move(frames);
    m_next = 0;
}

bool BambuService::advance()
{
    std::lock_guard<std::mutex> lock(m_mutex);
    if (m_next == m_frames.size())
        return false;
    auto& state = m_device["state"];
    json diff = json::object();
    for (const auto& field : m_frames.at(m_next++).items())
        if (!state.contains(field.key()) || state.at(field.key()) != field.value())
            diff[field.key()] = field.value();
    if (!diff.empty()) {
        state.update(diff);
        const auto revision = m_device.at("revision").get<size_t>() + 1;
        m_device["revision"] = revision;
        m_events.publish("bambu.status", {{"id", "replay"}, {"simulated", true}, {"revision", revision}, {"patch", diff}});
    }
    return m_next < m_frames.size();
}

}} // namespace Slic3r::Web
