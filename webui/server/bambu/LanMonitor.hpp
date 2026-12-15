#pragma once

#include "Storage.hpp"
#include <atomic>
#include <thread>

namespace Slic3r { namespace Web {

class BambuService;

// Subscribe only. No path from the browser to the printer's command topic.
class LanMonitor : private BambuLanConfig
{
public:
    LanMonitor(const std::filesystem::path& file, BambuService& service);
    ~LanMonitor();

private:
    void run();
    bool session();
    BambuService& m_service;
    std::atomic<bool> m_stop{false};
    std::thread m_worker;
};

}} // namespace Slic3r::Web
