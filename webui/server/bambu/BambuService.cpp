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
        plates.push_back({{"plate", item.at("plate")}, {"ams_mapping", slots}});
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
