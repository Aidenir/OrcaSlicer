#include "BambuService.hpp"
#include "events/EventBus.hpp"

#include <fstream>
#include <map>
#include <set>
#include <stdexcept>

namespace Slic3r { namespace Web {

using nlohmann::json;

BambuService::BambuService(EventBus& events, const std::filesystem::path& resources)
    : m_events(events), m_resources(resources), m_models(bambu_models(resources))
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
    server.route("GET", "/api/v1/bambu/models/{model}/image", [this](const HttpRequest& req) {
        const auto& id = req.params.at("model");
        if (m_models.contains(id) && id.find_first_not_of("ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-") == std::string::npos) {
            std::ifstream in(m_resources / "images" / ("printer_thumbnail_" + id + ".png"), std::ios::binary);
            if (in)
                return HttpResponse{200, "image/png", std::string(std::istreambuf_iterator<char>(in), {}), {}};
        }
        return HttpResponse::error(404, "no_image", "No printer image.");
    });
    server.route("POST", "/api/v1/bambu/replay", [this](const HttpRequest& req) {
        try {
            const auto body = json::parse(req.body);
            control_replay(body.at("action").get<std::string>(), body.at("revision"));
            return HttpResponse::json(200, R"({"simulated":true})");
        } catch (const json::exception&) {
            return HttpResponse::error(400, "bad_request", "Expected a replay action and revision.");
        } catch (const std::invalid_argument& e) {
            return HttpResponse::error(409, "replay_changed", e.what());
        }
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
    if (m_device.is_null() || request.at("device") != m_device.at("id") ||
        plan.at("model_id") != m_device.at("model_id"))
        throw std::invalid_argument("Select the matching printer profile and slice again.");
    const auto& state = m_device.at("state");
    if (!m_device.at("simulated").get<bool>() && state.value("connection", "") != "online")
        throw std::invalid_argument("Wait for a current printer report before checking the AMS.");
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
        if (state.contains("nozzle_diameter") && item.contains("nozzle_diameters") &&
            item.at("nozzle_diameters").size() == 1 && item.at("nozzle_diameters")[0] != state.at("nozzle_diameter"))
            throw std::invalid_argument("Nozzle diameter differs from the sliced profile. Check the nozzle and slice again.");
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
    return {{"simulated", m_device.at("simulated")}, {"plates", plates}};
}

static std::map<std::string, std::string> hms_messages(const std::filesystem::path& resources, const std::string& catalog)
{
    // Only the three-character catalog identifier is needed, never a printer serial.
    std::map<std::string, std::string> messages;

    if (!catalog.empty()) {
        if (catalog.size() != 3 || catalog.find_first_not_of("0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ") != std::string::npos)
            throw std::invalid_argument("Invalid HMS catalog.");
        std::ifstream file(resources / "hms" / ("hms_en_" + catalog + ".json"));
        if (!file)
            return {};
        const auto data = json::parse(file);
        for (const auto& entry : data.at("data").at("device_hms").at("en"))
            if (entry.contains("ecode") && entry.at("ecode").is_string() && entry.contains("intro") && entry.at("intro").is_string())
                messages.emplace(entry.at("ecode").get<std::string>(), entry.at("intro").get<std::string>());
    }
    return messages;
}

static void describe_alerts(json& patch, const std::map<std::string, std::string>& messages)
{
    if (patch.contains("hms"))
        for (auto& alert : patch.at("hms")) {
            const auto message = messages.find(alert.at("code").get<std::string>());
            if (message != messages.end())
                alert["message"] = message->second;
        }
}

void BambuService::load_replay(const std::filesystem::path& file)
{
    std::ifstream in(file);
    const auto fixture = json::parse(in, nullptr, false);
    if (!fixture.contains("model_id") || !fixture.at("model_id").is_string() ||
        !m_models.contains(fixture.at("model_id").get<std::string>()) ||
        !fixture.contains("reports") || !fixture.at("reports").is_array() || fixture.at("reports").empty())
        throw std::invalid_argument("Expected a known model_id and a non-empty reports array.");
    const auto messages = hms_messages(m_resources, fixture.value("hms_catalog", std::string()));
    json frames = json::array();
    for (const auto& report : fixture.at("reports")) {
        auto patch = bambu_status_patch(report);
        if (patch.empty())
            throw std::invalid_argument("Expected print.push_status with recognized fields.");
        describe_alerts(patch, messages);
        frames.push_back(std::move(patch));
    }
    std::lock_guard<std::mutex> lock(m_mutex);
    m_device = {{"id", "replay"}, {"simulated", true}, {"model_id", fixture.at("model_id")},
                {"name", m_models.at(fixture.at("model_id").get<std::string>()).at("00.00.00.00").at("display_name")},
                {"print_options", print_options(m_models.at(fixture.at("model_id").get<std::string>()))},
                {"state", json::object()}, {"revision", 0}};
    m_frames = std::move(frames);
    m_next = 0;
    m_paused_state.clear();
}

void BambuService::configure_lan(const std::string& model, const std::string& name, const std::string& catalog)
{
    std::lock_guard<std::mutex> lock(m_mutex);
    if (!m_models.contains(model) || !m_device.is_null())
        throw std::invalid_argument("Expected one known LAN printer.");
    m_messages = hms_messages(m_resources, catalog);
    m_device = {{"id", "lan"}, {"simulated", false}, {"model_id", model}, {"name", name},
                {"print_options", print_options(m_models.at(model))},
                {"state", {{"connection", "connecting"}}}, {"revision", 0}};
}

void BambuService::connection(const std::string& status)
{
    std::lock_guard<std::mutex> lock(m_mutex);
    if (m_device.at("state").value("connection", "") != status)
        publish({{"connection", status}}, true);
}

bool BambuService::receive_report(const json& report)
{
    auto patch = bambu_status_patch(report);
    if (patch.empty())
        return false;
    std::lock_guard<std::mutex> lock(m_mutex);
    describe_alerts(patch, m_messages);
    patch["connection"] = "online";
    publish(patch);
    return true;
}

bool BambuService::advance()
{
    std::lock_guard<std::mutex> lock(m_mutex);
    if (m_next == m_frames.size())
        return false;
    if (m_paused_state.empty())
        publish(m_frames.at(m_next++));
    return m_next < m_frames.size();
}

void BambuService::publish(const json& patch, bool replace)
{
    auto& state = m_device["state"];
    json diff = json::object();
    for (const auto& field : patch.items())
        if (replace || !state.contains(field.key()) || state.at(field.key()) != field.value())
            diff[field.key()] = field.value();
    if (diff.empty() && !replace)
        return;
    if (replace)
        state.clear();
    state.update(diff);
    const auto revision = m_device.at("revision").get<size_t>() + 1;
    m_device["revision"] = revision;
    m_events.publish("bambu.status", {{"id", m_device.at("id")}, {"simulated", m_device.at("simulated")}, {"revision", revision},
                                      {"replace", replace}, {"patch", diff}});
}

void BambuService::control_replay(const std::string& action, const json& revision)
{
    std::lock_guard<std::mutex> lock(m_mutex);
    if (m_device.is_null() || !m_device.at("simulated").get<bool>() || !revision.is_number_integer() || m_device.at("revision") != revision)
        throw std::invalid_argument("The simulation changed. Review the current state.");
    const auto state = m_device.at("state").value("gcode_state", "");
    if (action == "restart") {
        m_paused_state.clear();
        m_next = 1;
        publish(m_frames.at(0), true);
    } else if (action == "pause" && m_next < m_frames.size() && (state == "RUNNING" || state == "PREPARE")) {
        m_paused_state = state;
        publish({{"gcode_state", "PAUSE"}});
    } else if (action == "resume" && !m_paused_state.empty()) {
        publish({{"gcode_state", m_paused_state}});
        m_paused_state.clear();
    } else if (action == "stop" && (state == "RUNNING" || state == "PREPARE" || state == "PAUSE")) {
        m_paused_state.clear();
        m_next = m_frames.size();
        publish({{"gcode_state", "STOPPED"}});
    } else {
        throw std::invalid_argument("This simulation action is unavailable.");
    }
}

}} // namespace Slic3r::Web
