#pragma once

#include "HttpServer.hpp"

#include <chrono>
#include <cstddef>
#include <cstdint>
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
    std::string session_key(const std::string& token) const;

    std::filesystem::path file;
    std::mutex mutex;
    std::string record; // Empty only before initial setup.
    std::filesystem::path session_file;
    std::map<std::string, std::int64_t> sessions;
    unsigned failures = 0;
    Clock::time_point retry_after{};
};

}} // namespace Slic3r::Web
