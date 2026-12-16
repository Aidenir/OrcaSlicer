#pragma once

#include "Storage.hpp"
#include "Control.hpp"
#include <atomic>
#include <filesystem>
#include <string>
#include <thread>

namespace Slic3r { namespace Web {

class BambuService;

// Only managed printers with operator authorization can submit typed commands.
class LanMonitor : private BambuLanConfig
{
public:
    LanMonitor(const std::filesystem::path& file, BambuService& service, const std::string& transport = {});
    ~LanMonitor();
    Control control;

private:
    void run();
    bool session();
    bool centauri_session();
    bool moonraker_session();
    BambuService& m_service;
    std::filesystem::path m_file;
    bool m_plugin;
    std::atomic<bool> m_stop{false};
    std::thread m_worker;
};

}} // namespace Slic3r::Web
