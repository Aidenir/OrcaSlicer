#include "ElegooCloud.hpp"
#include "events/JobRegistry.hpp"
#include "http/HttpServer.hpp"

#include <algorithm>
#include <cstddef>
#include <curl/curl.h>
#include <fstream>
#include <memory>
#include <mutex>
#include <stdexcept>
#include <utility>

namespace Slic3r { namespace Web {
namespace {
namespace fs = std::filesystem;
using nlohmann::json;

constexpr char devices[] = "/device-management-server/device/list";
constexpr char refresh[] = "/account-center-server/account-auth/token/refresh";

json matrix(const std::string& path, const std::string& token, const json& body)
{
    static const auto init = curl_global_init(CURL_GLOBAL_DEFAULT);
    std::unique_ptr<CURL, decltype(&curl_easy_cleanup)> handle(curl_easy_init(), curl_easy_cleanup);
    auto* curl = handle.get();
    using Headers = std::unique_ptr<curl_slist, decltype(&curl_slist_free_all)>;
    Headers headers(curl_slist_append(nullptr, "Content-Type: application/json"), curl_slist_free_all);
    if (init != CURLE_OK || !curl || !headers || !curl_slist_append(headers.get(), ("Authorization: Bearer " + token).c_str()))
        throw std::runtime_error("HTTP unavailable");
    std::string response;
    const auto payload = body.dump();
    const auto url = "https://matrix.elegoo.com/api/v1" + path;
    auto receive = +[](char* data, size_t size, size_t count, void* dest) -> size_t {
        auto& bytes = *static_cast<std::string*>(dest);
        if (size * count > 2 * 1024 * 1024 - bytes.size())
            return 0;
        bytes.append(data, size * count);
        return size * count;
    };
    long status = 0;
    if (curl_easy_setopt(curl, CURLOPT_URL, url.c_str()) ||
        curl_easy_setopt(curl, CURLOPT_USERAGENT, "OrcaSlicer-WebUI/1.0") ||
        curl_easy_setopt(curl, CURLOPT_HTTPHEADER, headers.get()) ||
        curl_easy_setopt(curl, CURLOPT_NOSIGNAL, 1L) ||
        curl_easy_setopt(curl, CURLOPT_CONNECTTIMEOUT, 5L) ||
        curl_easy_setopt(curl, CURLOPT_TIMEOUT, 15L) ||
        curl_easy_setopt(curl, CURLOPT_WRITEFUNCTION, receive) ||
        curl_easy_setopt(curl, CURLOPT_WRITEDATA, &response) ||
        (!body.is_null() && curl_easy_setopt(curl, CURLOPT_POSTFIELDS, payload.c_str())) ||
        curl_easy_perform(curl) || curl_easy_getinfo(curl, CURLINFO_RESPONSE_CODE, &status))
        throw std::runtime_error("Matrix unreachable");
    if (status == 401)
        return {{"code", 401}};
    if (status != 200)
        throw std::runtime_error("Matrix unavailable");
    return json::parse(response);
}

bool expired(const json& reply)
{
    const int code = reply.at("code");
    return code == 401 || code == 30010 || code == 30012;
}

bool valid_token(const std::string& token)
{
    return !token.empty() && token.size() <= 16384 &&
           std::all_of(token.begin(), token.end(), [](unsigned char c) { return c > 32 && c < 127; });
}

struct Account
{
    fs::path file;
    ElegooRequest request;
    std::mutex mutex;
    json printers = json::array();

    void save(const json& session)
    {
        fs::create_directories(file.parent_path());
#ifndef _WIN32
        fs::permissions(file.parent_path(), fs::perms::owner_all);
#endif
        auto tmp = file;
        tmp += ".tmp";
        fs::remove(tmp);
        try {
            std::ofstream out;
            out.exceptions(std::ios::failbit | std::ios::badbit);
            out.open(tmp, std::ios::binary);
#ifndef _WIN32
            fs::permissions(tmp, fs::perms::owner_read | fs::perms::owner_write);
#endif
            out << session.dump();
            out.close();
            fs::rename(tmp, file);
        } catch (...) {
            fs::remove(tmp);
            throw;
        }
    }

    json run(const json& input)
    {
        // Serialize refresh and disconnect across all browser windows.
        std::lock_guard<std::mutex> lock(mutex);
        const auto action = input.at("action").get<std::string>();
        const bool login = action == "login";
        if (action == "disconnect") {
            fs::remove(file);
            printers.clear();
            return {{"printers", nullptr}};
        }
        if (login && fs::exists(file))
            return {{"error", "connected"}};
        if (!login && !fs::exists(file))
            return {{"printers", nullptr}};

        auto session = login ? input : json::parse(std::ifstream(file));
        auto token = session.at("accessToken").get<std::string>();
        auto renewal = session.value("refreshToken", "");
        if (!valid_token(token) || (!renewal.empty() && !valid_token(renewal)))
            return {{"error", "invalid"}};

        std::string path = devices;
        if (action == "files") {
            const auto serial = input.at("serial").get<std::string>();
            const auto page = input.at("page").get<int>();
            if (page < 1 || page > 100000 || serial.empty() ||
                serial.find_first_not_of("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-") != std::string::npos ||
                std::none_of(printers.begin(), printers.end(), [&](const json& p) { return p.at("serial") == serial; }))
                return {{"error", "invalid"}};
            path = "/device-management-server/local-file/page?serialNo=" + serial + "&pageNo=" + std::to_string(page) + "&pageSize=20";
        }
        auto reply = request(path, token, nullptr);
        if (expired(reply) && !login && !renewal.empty()) {
            reply = request(refresh, token, {{"refreshToken", renewal}, {"clientId", "Slicer"}});
            if (reply.at("code") == 0) {
                const auto& data = reply.at("data");
                token = data.at("accessToken").get<std::string>();
                const auto rotated = data.value("refreshToken", "");
                if (!rotated.empty())
                    renewal = rotated;
                if (!valid_token(token) || !valid_token(renewal))
                    throw std::runtime_error("Invalid session");
                save({{"accessToken", token}, {"refreshToken", renewal}});
                reply = request(path, token, nullptr);
            }
        }
        if (expired(reply)) {
            if (!login)
                fs::remove(file);
            printers.clear();
            return {{"error", "expired"}};
        }
        if (reply.at("code") != 0)
            throw std::runtime_error("Matrix error");
        const auto& data = reply.at("data");
        if (action == "files") {
            const auto& list = data.at("list");
            if (!list.is_array())
                throw std::runtime_error("Invalid catalog");
            json files = json::array();
            for (const auto& row : list) {
                auto name = row.value("filename", row.value("fileName", ""));
                if (!name.empty())
                    files.push_back(name);
            }
            const bool more = data.contains("total") ? input.at("page").get<int>() * 20 < data.at("total").get<int>() : list.size() == 20;
            return {{"printers", printers}, {"files", files}, {"more", more}};
        }
        if (!data.is_array())
            throw std::runtime_error("Invalid printer list");
        json rows = json::array();
        for (const auto& row : data) {
            const auto sn = row.value("serialNo", "");
            if (!sn.empty())
                rows.push_back({{"serial", sn}, {"name", row.value("deviceName", sn)}});
        }
        if (login)
            save({{"accessToken", token}, {"refreshToken", renewal}});
        printers = std::move(rows);
        return {{"printers", printers}};
    }
};
}

void register_elegoo_cloud(HttpServer& server, JobRegistry& jobs, const fs::path& data, ElegooRequest request)
{
    auto account = std::make_shared<Account>();
    account->file = data / "elegoo" / "session.json";
    account->request = request ? std::move(request) : matrix;
    server.route("POST", "/api/v1/elegoo/cloud", [account, &jobs](const HttpRequest& req) {
        if (req.content_type != "application/json" || req.body.size() > 35000)
            return HttpResponse::error(400, "bad_request", "Expected an Elegoo Cloud request.");
        auto input = json::parse(req.body, nullptr, false);
        if (!input.is_object() || !input.contains("action") ||
            (input["action"] != "login" && input["action"] != "list" && input["action"] != "files" && input["action"] != "disconnect"))
            return HttpResponse::error(400, "bad_request", "Unknown Elegoo Cloud action.");
        // Job metadata and errors are broadcast. Never forward the request or raw Matrix response.
        auto id = jobs.start("elegoo", json::object(), [account, input = std::move(input)](JobContext& job) {
            job.throw_if_cancelled();
            try {
                return account->run(input);
            } catch (...) {
                return json{{"error", "unavailable"}};
            }
        });
        return HttpResponse::json(202, json{{"job", id}}.dump());
    });
}

}} // namespace Slic3r::Web
