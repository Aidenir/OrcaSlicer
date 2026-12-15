#pragma once

#include <filesystem>
#include <map>
#include <mutex>
#include <nlohmann/json.hpp>

namespace Slic3r { namespace Web {

class EventBus;
class HttpServer;

// Only recognized fields reach the browser. Reports usually contain only the fields that changed.
nlohmann::json bambu_status_patch(const nlohmann::json& report);
nlohmann::json bambu_models(const std::filesystem::path& resources);
nlohmann::json bambu_plugin_inventory(const std::filesystem::path& plugins);

class BambuService
{
public:
    BambuService(EventBus& events, const std::filesystem::path& resources);
    void add_routes(HttpServer& server);
    void load_replay(const std::filesystem::path& file);
    bool advance();
    void configure_lan(const std::string& model, const std::string& name, const std::string& catalog);
    void connection(const std::string& status);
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
    nlohmann::json m_device;
};

}} // namespace Slic3r::Web
