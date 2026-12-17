#include "Authentication.hpp"

#include <nlohmann/json.hpp>
#include <openssl/crypto.h>
#include <openssl/evp.h>
#include <openssl/rand.h>

#include <algorithm>
#include <array>
#include <chrono>
#include <cstdio>
#include <cstdint>
#include <filesystem>
#include <fstream>
#include <mutex>
#include <stdexcept>
#include <string>
#include <utility>

namespace Slic3r { namespace Web {
namespace {

using namespace std::chrono_literals;
constexpr auto lifetime = std::chrono::duration_cast<std::chrono::seconds>(30 * 24h).count();
constexpr size_t max_sessions = 128;

std::int64_t now_seconds()
{
    return std::chrono::duration_cast<std::chrono::seconds>(std::chrono::system_clock::now().time_since_epoch()).count();
}

constexpr char prefix[] = "pbkdf2-sha256:600000:";
constexpr size_t salt_offset = sizeof(prefix) - 1;

std::string hex(const unsigned char* data, size_t size)
{
    constexpr char digits[] = "0123456789abcdef";
    std::string result;
    for (size_t i = 0; i < size; ++i) {
        result += digits[data[i] >> 4];
        result += digits[data[i] & 15];
    }
    return result;
}

std::string random_token()
{
    std::array<unsigned char, 32> bytes;
    if (RAND_bytes(bytes.data(), bytes.size()) != 1)
        throw std::runtime_error("Cannot generate authentication secret.");
    return hex(bytes.data(), bytes.size());
}

std::string password_record(const std::string& password, const std::string& salt)
{
    std::array<unsigned char, 32> hash;
    if (PKCS5_PBKDF2_HMAC(password.data(), static_cast<int>(password.size()),
                          reinterpret_cast<const unsigned char*>(salt.data()), static_cast<int>(salt.size()),
                          600000, EVP_sha256(), hash.size(), hash.data()) != 1)
        throw std::runtime_error("Cannot hash password.");
    return prefix + salt + ":" + hex(hash.data(), hash.size());
}

void save(const std::filesystem::path& file, const std::string& value)
{
    auto temp = file;
    temp += ".tmp";
    std::ofstream output;
    output.exceptions(std::ios::failbit | std::ios::badbit);
    output.open(temp);
    std::filesystem::permissions(temp, std::filesystem::perms::owner_read | std::filesystem::perms::owner_write);
    output << value << '\n';
    output.close();
    std::filesystem::rename(temp, file);
}

} // namespace

Authentication::Authentication(std::filesystem::path path) : file(std::move(path))
{
    session_file = file.parent_path() / "web-sessions";
    if (!std::filesystem::exists(file))
        return;
    std::ifstream input(file);
    if (!std::getline(input, record) || input.peek() != EOF ||
        (record != "disabled" && (record.size() != salt_offset + 129 || record.compare(0, salt_offset, prefix) != 0 ||
                                  record[salt_offset + 64] != ':')))
        throw std::runtime_error("Cannot read Web UI password configuration.");

    std::ifstream saved(session_file);
    if (!saved || record == "disabled")
        return;
    const auto entries = nlohmann::json::parse(saved, nullptr, false);
    if (!entries.is_object() || entries.size() > max_sessions)
        return;
    const auto now = now_seconds();
    for (const auto& [key, expiry] : entries.items())
        if (key.size() == 64 && expiry.is_number_unsigned() && expiry > now && expiry <= now + lifetime)
            sessions.emplace(key, expiry.get<std::int64_t>());
}

// A copied session file contains no bearer tokens. Changing the password record
// also invalidates old keys if the server stops between the two file writes.
std::string Authentication::session_key(const std::string& token) const
{
    if (token.size() != 64)
        return {};
    const auto input = record + token;
    std::array<unsigned char, 32> hash;
    if (EVP_Digest(input.data(), input.size(), hash.data(), nullptr, EVP_sha256(), nullptr) != 1)
        throw std::runtime_error("Cannot hash session token.");
    return hex(hash.data(), hash.size());
}

bool Authentication::valid_session(const std::string& token) const
{
    auto it = sessions.find(session_key(token));
    return it != sessions.end() && it->second > now_seconds();
}

bool Authentication::allowed(const std::string& token)
{
    std::lock_guard lock(mutex);
    return record == "disabled" || valid_session(token);
}

HttpResponse Authentication::handle(const std::string& method, const std::string& body, const std::string& token, bool secure)
{
    std::lock_guard lock(mutex);
    auto state = [&](const std::string& id) {
        const char* mode = record.empty() ? "setup" : record == "disabled" ? "disabled" :
                           valid_session(id) ? "authenticated" : "login";
        return HttpResponse::json(200, nlohmann::json{{"state", mode}}.dump());
    };
    if (method == "GET")
        return state(token);
    if (method != "POST")
        return HttpResponse::error(405, "method_not_allowed", "Use GET or POST.");

    auto invalid = [] { return HttpResponse::error(400, "invalid_request", "Invalid password request."); };
    if (body.size() > max_body)
        return invalid();
    const auto json = nlohmann::json::parse(body, nullptr, false);
    if (!json.is_object())
        return invalid();
    auto field = [&](const char* name) {
        const auto it = json.find(name);
        return it != json.end() && it->is_string() ? it->get<std::string>() : std::string();
    };
    const auto action = field("action");
    const auto password = field("password");
    const auto next = field("new_password");
    const bool enabled = !record.empty() && record != "disabled";
    if (action != "login" && action != "setup" && action != "change" && action != "disable" && action != "logout")
        return invalid();
    if (enabled ? action == "setup" : action != "setup")
        return HttpResponse::error(409, "state_changed", "Reload to check password settings.");
    if (enabled && action != "login" && !valid_session(token))
        return HttpResponse::error(401, "login_required", "Sign in again.");
    if (action == "setup" || action == "change") {
        // The JSON parser has validated UTF-8. Count code points, excluding continuation bytes.
        const auto length = std::count_if(next.begin(), next.end(), [](unsigned char c) { return (c & 0xc0) != 0x80; });
        if (length < 8 || next.size() > 1024 || next.find_first_not_of(" \t\r\n") == std::string::npos)
            return HttpResponse::error(400, "invalid_password", "Use at least 8 characters and at most 1024 bytes.");
    }
    if (enabled && action != "logout") {
        if (Clock::now() < retry_after)
            return HttpResponse::error(429, "rate_limit", "Try again in 30 seconds.");
        if (password.empty() || password.size() > 1024)
            return invalid();
        const auto candidate = password_record(password, record.substr(salt_offset, 64));
        if (CRYPTO_memcmp(record.data(), candidate.data(), record.size()) != 0) {
            if (++failures >= 5) {
                retry_after = Clock::now() + 30s;
                failures = 0;
            }
            return HttpResponse::error(401, "wrong_password", "Incorrect password.");
        }
        failures = 0;
    }

    const bool issue = action != "disable" && action != "logout";
    const std::string id = issue ? random_token() : "";
    if (action == "disable" || action == "setup" || action == "change") {
        const auto value = issue ? password_record(next, random_token()) : std::string("disabled");
        save(file, value);
        record = value;
        sessions.clear();
    }
    auto updated = sessions;
    updated.erase(session_key(token));
    const auto now = now_seconds();
    for (auto it = updated.begin(); it != updated.end();) {
        if (it->second <= now)
            it = updated.erase(it);
        else
            ++it;
    }
    if (issue) {
        if (updated.size() >= max_sessions)
            updated.erase(std::min_element(updated.begin(), updated.end(), [](const auto& a, const auto& b) {
                return a.second < b.second;
            }));
        updated[session_key(id)] = now + lifetime;
    }
    save(session_file, nlohmann::json(updated).dump());
    sessions.swap(updated);
    auto reply = state(id);
    reply.headers.emplace_back("Set-Cookie", "orca_session=" + id + "; Path=/; HttpOnly; SameSite=Strict" +
                               (secure ? "; Secure" : "") + "; Max-Age=" + std::to_string(issue ? lifetime : 0));
    return reply;
}

}} // namespace Slic3r::Web
