#pragma once

#include <filesystem>
#include <chrono>
#include <map>
#include <memory>
#include <mutex>
#include <nlohmann/json.hpp>
#include <string>

namespace Slic3r { namespace Web {

class BambuService;
class HttpServer;
class LanMonitor;
class SliceService;
class PresetService;
class Camera;
class PrintLibrary;
class JobRegistry;

class PrinterRegistry
{
public:
    PrinterRegistry(BambuService& service, const std::filesystem::path& data, const std::filesystem::path& resources, bool enabled);
    ~PrinterRegistry();
    void add_routes(HttpServer& server);
    void add_control_routes(HttpServer& server, SliceService& slicing, PresetService& presets, JobRegistry& jobs);

private:
    struct Entry {
        std::string serial;
        std::unique_ptr<LanMonitor> monitor;
        std::shared_ptr<BambuService> printer;
        std::shared_ptr<Camera> camera;
        std::chrono::steady_clock::time_point next_start{};
    };
    nlohmann::json physical_presets() const;
    void start(const std::string& id, const nlohmann::json& config);
    BambuService& m_service;
    std::filesystem::path m_root, m_ca;
    bool m_enabled;
    std::shared_ptr<PrintLibrary> m_library;
    bool m_controls = false;
    std::mutex m_mutex;
    std::map<std::string, Entry> m_entries;
};

}} // namespace Slic3r::Web
