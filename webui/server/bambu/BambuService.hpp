#pragma once

#include <cstdint>
#include <functional>
#include <optional>
#include <filesystem>
#include <map>
#include <memory>
#include <mutex>
#include <string>
#include <nlohmann/json.hpp>

namespace Slic3r { namespace Web {

class EventBus;
class HttpServer;

struct AmsInventory
{
    struct Tray { int bit; nlohmann::json slot; };
    std::map<int, Tray> trays;
    std::optional<uint32_t> present;
};

// Only recognized fields reach the browser. Reports usually contain only the fields that changed.
nlohmann::json bambu_status_patch(const nlohmann::json& report, AmsInventory* inventory = nullptr);
nlohmann::json bambu_models(const std::filesystem::path& resources);
nlohmann::json bambu_plugin_inventory(const std::filesystem::path& plugins);

class BambuService
{
public:
    BambuService(EventBus& events, const std::filesystem::path& resources);
    void add_routes(HttpServer& server);
    std::shared_ptr<BambuService> add_printer(const std::string& id, const std::string& transport);
    void remove_printer(const std::string& id);
    bool known_model(const std::string& model) const { return m_models.contains(model); }
    void load_replay(const std::filesystem::path& file);
    bool advance();
    void configure_lan(const std::string& model, const std::string& name, const std::string& catalog);
    nlohmann::json snapshot();
    void enable_controls(bool camera);
    using Observer = std::function<void(const nlohmann::json&)>;
    void observe(Observer observer);
    void connection(const std::string& status);
    void remember(const std::string& project, const nlohmann::json& plan, const std::string& name);
    void canvas(const nlohmann::json& info);
    bool receive_report(const nlohmann::json& report);
    void control_replay(const std::string& action, const nlohmann::json& revision);
    // Read-only rehearsal, with no route to a print queue or network agent.
    nlohmann::json check_mapping(const nlohmann::json& plan, const nlohmann::json& request);

private:
    void publish(const nlohmann::json& patch, bool replace = false);
    std::map<std::string, std::string> m_messages;
    EventBus&      m_events;
    std::filesystem::path m_resources;
    std::string    m_paused_state;
    nlohmann::json m_models;
    nlohmann::json m_frames;
    size_t         m_next = 0;
    std::mutex     m_mutex;
    AmsInventory m_ams;
    Observer m_observer;
    nlohmann::json m_device;
    std::string m_id = "lan", m_transport;
    std::map<std::string, std::shared_ptr<BambuService>> m_printers;
};

}} // namespace Slic3r::Web
