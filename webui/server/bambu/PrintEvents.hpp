#pragma once

#include <condition_variable>
#include <map>
#include <mutex>
#include <string>

namespace Slic3r::Web {

// The monitor never waits for a push provider. Coalesce pending events by printer.
struct PrintEvents {
    std::mutex mutex;
    std::condition_variable wake;
    std::map<std::string, std::string> pending;
    bool stopping = false;
    void notify(const std::string& id, const std::string& status)
    {
        std::lock_guard lock(mutex);
        pending[id] = status;
        wake.notify_one();
    }
};

inline PrintEvents print_events;

} // namespace Slic3r::Web
