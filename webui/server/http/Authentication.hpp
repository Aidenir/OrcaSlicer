#pragma once

#include "HttpServer.hpp"

#include <chrono>
#include <cstddef>
#include <filesystem>
#include <map>
#include <mutex>
#include <string>

namespace Slic3r { namespace Web {

class Authentication
{
public:
    static constexpr std::size_t max_body = 16384;

    explicit Authentication(std::filesystem::path file);
    bool allowed(const std::string& token);
    HttpResponse handle(const std::string& method, const std::string& body, const std::string& token, bool secure);

private:
    using Clock = std::chrono::steady_clock;
    bool valid_session(const std::string& token) const;
    void save(const std::string& record);

    std::filesystem::path file;
    std::mutex mutex;
    std::string record; // Empty only before initial setup.
    std::map<std::string, Clock::time_point> sessions;
    unsigned failures = 0;
    Clock::time_point retry_after{};
};

}} // namespace Slic3r::Web
