#include "ElegooCloud.hpp"
#include "events/JobRegistry.hpp"
#include "http/HttpServer.hpp"

#include <algorithm>
#include <chrono>
#include <cstddef>
#include <array>
#include <openssl/evp.h>
#include <openssl/rand.h>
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

// The Linux dependency build can bake a build-tree OpenSSL trust path into
// libcurl. Use the runtime distribution's trust store for both HTTPS services.
bool trust_store(CURL* curl)
{
#ifdef __linux__
    for (const char* path : {"/etc/ssl/certs/ca-certificates.crt", "/etc/pki/tls/certs/ca-bundle.crt", "/etc/ssl/ca-bundle.pem"})
        if (fs::is_regular_file(path)) return curl_easy_setopt(curl, CURLOPT_CAINFO, path) == CURLE_OK;
#else
    (void)curl;
#endif
    return true;
}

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
    if (!trust_store(curl) || curl_easy_setopt(curl, CURLOPT_URL, url.c_str()) ||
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

using Clock = std::chrono::steady_clock;

struct Link {
    std::string owner, serial;
    Clock::time_point deadline{};
    json credentials, download;
    bool active() const { return !owner.empty() && Clock::now() < deadline; }
    void touch() { deadline = Clock::now() + std::chrono::seconds(90); }
};

struct Account
{
    fs::path file;
    ElegooRequest request;
    std::mutex mutex;
    json printers = json::array();
    Link link;
    bool live = false;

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

    json fetch(const std::string& path, const json& input = nullptr, bool login = false)
    {
        auto session = login ? input : json::parse(std::ifstream(file));
        auto token = session.at("accessToken").get<std::string>();
        auto renewal = session.value("refreshToken", "");
        if (!valid_token(token) || (!renewal.empty() && !valid_token(renewal)))
            return {{"error", "invalid"}};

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
            link = {};
            printers.clear();
            return {{"error", "expired"}};
        }
        if (reply.at("code") != 0)
            throw std::runtime_error("Matrix error");
        return reply;
    }

    json run(const json& input)
    {
        // Serialize refresh and disconnect across all browser windows.
        std::lock_guard<std::mutex> lock(mutex);
        const auto action = input.at("action").get<std::string>();
        const bool login = action == "login";
        if (action == "disconnect") {
            fs::remove(file);
            link = {};
            printers.clear();
            return {{"printers", nullptr}};
        }
        if (login && fs::exists(file))
            return {{"error", "connected"}};
        if (!login && !fs::exists(file))
            return {{"printers", nullptr}};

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
        const bool connect = action == "connect" || action == "renew";
        if (connect) {
            const auto owner = input.at("owner").get<std::string>();
            const auto serial = input.at("serial").get<std::string>();
            if (!live || owner.size() != 32 || serial.empty() || serial.size() > 128 ||
                std::none_of(printers.begin(), printers.end(), [&](const json& p) { return p.at("serial") == serial; }))
                return {{"error", "invalid"}};
            if (action == "renew" && (!link.active() || link.owner != owner || link.serial != serial))
                return {{"error", "expired"}};
            if (action == "connect" && link.active()) return {{"error", "in_use"}};
            path = "/device-management-server/device/list/agora-token?source=slicer";
        }
        auto reply = fetch(path, input, login);
        if (reply.contains("error")) return reply;
        const auto& data = reply.at("data");
        if (connect) {
            const auto& rows = data.at("devices");
            if (!rows.is_array() || std::none_of(rows.begin(), rows.end(), [&](const json& row) {
                return row.at("serialNo") == input.at("serial");
            })) return {{"error", "invalid"}};
            const auto& a = data.at("agoraToken");
            json credentials{{"user", a.at("userId")}, {"id", a.at("rtmUserId")}, {"token", a.at("rtmToken")}};
            if (a.contains("rtcToken") && a.contains("rtcUserId")) {
                credentials["video"] = a.at("rtcToken");
                credentials["uid"] = a.at("rtcUserId");
            }
            if (action == "connect") link = {};
            link.owner = input.at("owner").get<std::string>();
            link.serial = input.at("serial").get<std::string>();
            link.credentials = std::move(credentials);
            link.touch();
            return {{"ready", true}};
        }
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
            save({{"accessToken", input.at("accessToken")}, {"refreshToken", input.value("refreshToken", "")}});
        printers = std::move(rows);
        return {{"printers", printers}, {"live", live}};
    }
};
std::string hex(const unsigned char* bytes, size_t count)
{
    const char* digits = "0123456789abcdef";
    std::string text;
    for (size_t i = 0; i < count; ++i) {
        text += digits[bytes[i] >> 4];
        text += digits[bytes[i] & 15];
    }
    return text;
}

// The signed entrypoint is supplied only by Matrix. No bearer credentials or
// signed URLs are included in public job metadata or exception messages.
void upload(Account& account, const std::string& owner, const std::string& path, const std::string& name, JobContext& job)
{
    std::ifstream file(fs::u8path(path), std::ios::binary | std::ios::ate);
    const auto size = static_cast<std::streamoff>(file.tellg());
    if (size <= 0 || size >= 500LL * 1024 * 1024)
        throw std::invalid_argument("Elegoo Cloud requires a nonempty file under 500 MiB.");
    file.seekg(0);
    std::unique_ptr<EVP_MD_CTX, decltype(&EVP_MD_CTX_free)> md(EVP_MD_CTX_new(), EVP_MD_CTX_free);
    if (!md || !EVP_DigestInit_ex(md.get(), EVP_md5(), nullptr)) throw std::runtime_error("Checksum unavailable.");
    std::array<unsigned char, 65536> chunk{};
    while (file.read(reinterpret_cast<char*>(chunk.data()), chunk.size()) || file.gcount()) {
        job.throw_if_cancelled();
        if (!EVP_DigestUpdate(md.get(), chunk.data(), file.gcount())) throw std::runtime_error("Checksum failed.");
    }
    unsigned char hash[EVP_MAX_MD_SIZE], base64[25];
    unsigned length = 0;
    if (!file.eof() || !EVP_DigestFinal_ex(md.get(), hash, &length) || length != 16 ||
        EVP_EncodeBlock(base64, hash, 16) != 24) throw std::runtime_error("Checksum failed.");
    file.clear();
    file.seekg(0);
    static const auto init = curl_global_init(CURL_GLOBAL_DEFAULT);
    std::unique_ptr<CURL, decltype(&curl_easy_cleanup)> curl(curl_easy_init(), curl_easy_cleanup);
    if (init != CURLE_OK || !curl) throw std::runtime_error("Upload unavailable.");
    const std::string checksum(reinterpret_cast<char*>(base64), 24);
    std::unique_ptr<char, decltype(&curl_free)> encoded(curl_easy_escape(curl.get(), checksum.c_str(), 24), curl_free);
    if (!encoded) throw std::runtime_error("Checksum failed.");
    std::string put, url;
    {
        std::lock_guard lock(account.mutex);
        if (!account.link.active() || account.link.owner != owner) throw std::runtime_error("Disconnected.");
        auto reply = account.fetch("/device-management-server/oss/biz-entrypoint?bucketAlias=iot-private&module=gcode&filename=" +
                                   name + "&fileMd5=" + encoded.get());
        put = reply.at("data").at("entrypoint").get<std::string>();
        url = reply.at("data").at("accessUrl").get<std::string>();
    }
    if (put.rfind("https://", 0) || url.rfind("https://", 0)) throw std::runtime_error("Expected secure storage.");
    std::unique_ptr<curl_slist, decltype(&curl_slist_free_all)> headers(
        curl_slist_append(nullptr, "Content-Type: application/octet-stream"), curl_slist_free_all);
    if (!headers || !curl_slist_append(headers.get(), ("Content-MD5: " + checksum).c_str()))
        throw std::runtime_error("Upload unavailable.");
    auto read = +[](char* dest, size_t a, size_t b, void* stream) -> size_t {
        auto& in = *static_cast<std::ifstream*>(stream);
        in.read(dest, a * b);
        return in.bad() ? CURL_READFUNC_ABORT : static_cast<size_t>(in.gcount());
    };
    auto progress = +[](void* data, curl_off_t, curl_off_t, curl_off_t total, curl_off_t sent) {
        auto& ctx = *static_cast<JobContext*>(data);
        if (total > 0) ctx.progress(int(sent * 99 / total), "Uploading to Elegoo Cloud");
        return ctx.cancelled() ? 1 : 0;
    };
    auto discard = +[](char*, size_t a, size_t b, void*) { return a * b; };
    auto* c = curl.get();
    long status = 0;
    job.throw_if_cancelled();
    if (!trust_store(c) || curl_easy_setopt(c, CURLOPT_URL, put.c_str()) || curl_easy_setopt(c, CURLOPT_HTTPHEADER, headers.get()) ||
        curl_easy_setopt(c, CURLOPT_UPLOAD, 1L) || curl_easy_setopt(c, CURLOPT_INFILESIZE_LARGE, curl_off_t(size)) ||
        curl_easy_setopt(c, CURLOPT_READFUNCTION, read) || curl_easy_setopt(c, CURLOPT_READDATA, &file) ||
        curl_easy_setopt(c, CURLOPT_WRITEFUNCTION, discard) || curl_easy_setopt(c, CURLOPT_NOSIGNAL, 1L) ||
        curl_easy_setopt(c, CURLOPT_CONNECTTIMEOUT, 10L) || curl_easy_setopt(c, CURLOPT_TIMEOUT, 900L) ||
        curl_easy_setopt(c, CURLOPT_NOPROGRESS, 0L) || curl_easy_setopt(c, CURLOPT_XFERINFOFUNCTION, progress) ||
        curl_easy_setopt(c, CURLOPT_XFERINFODATA, &job) || curl_easy_perform(c) ||
        curl_easy_getinfo(c, CURLINFO_RESPONSE_CODE, &status) || status < 200 || status >= 300) {
        job.throw_if_cancelled();
        throw std::runtime_error("Elegoo Cloud upload failed.");
    }
    std::lock_guard lock(account.mutex);
    if (!account.link.active() || account.link.owner != owner) throw std::runtime_error("Disconnected.");
    account.link.download = {{"filename", name}, {"url", url}, {"md5", hex(hash, length)}};
}


}

void register_elegoo_cloud(HttpServer& server, JobRegistry& jobs, const fs::path& data, ElegooRequest request, ElegooLive live)
{
    auto account = std::make_shared<Account>();
    account->live = bool(live.submit);
    account->file = data / "elegoo" / "session.json";
    account->request = request ? std::move(request) : matrix;
    server.route("POST", "/api/v1/elegoo/cloud", [account, &jobs](const HttpRequest& req) {
        if (req.content_type != "application/json" || req.body.size() > 35000)
            return HttpResponse::error(400, "bad_request", "Expected an Elegoo Cloud request.");
        auto input = json::parse(req.body, nullptr, false);
        if (!input.is_object() || !input.contains("action") ||
            (input["action"] != "login" && input["action"] != "list" && input["action"] != "files" && input["action"] != "disconnect" &&
             input["action"] != "connect" && input["action"] != "renew"))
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
    if (!account->live) return;
    server.route("POST", "/api/v1/elegoo/live", [account, live](const HttpRequest& req) {
        if (req.content_type != "application/json" || req.body.size() > 1024 * 1024)
            return HttpResponse::error(400, "bad_request", "Expected an Elegoo request.");
        try {
            const auto body = json::parse(req.body);
            const auto action = body.at("action").get<std::string>();
            const auto owner = body.at("owner").get<std::string>();
            std::unique_lock lock(account->mutex, std::try_to_lock);
            if (!lock) return HttpResponse::error(409, "busy", "Elegoo Cloud is busy.");
            auto& link = account->link;
            if (!link.active() || owner != link.owner || body.at("serial") != link.serial)
                return HttpResponse::error(409, "lost", "Reconnect to the cloud printer.");
            link.touch();
            json result = true;
            if (action == "release") link = {};
            else if (action == "credentials" || action == "download") {
                auto& value = action == "credentials" ? link.credentials : link.download;
                if (!value.is_object() || (action == "download" && value.at("filename") != body.at("name")))
                    return HttpResponse::error(409, "missing", "No pending Elegoo response.");
                result = std::exchange(value, nullptr);
            } else if (action == "upload") {
                unsigned char random[12];
                if (RAND_bytes(random, sizeof random) != 1) throw std::runtime_error("No filename.");
                const auto name = "Orca-" + hex(random, sizeof random) + ".gcode";
                link.download = nullptr;
                lock.unlock();
                auto id = live.submit(body, name, [account, owner](const std::string& file, const std::string& filename, JobContext& job) {
                    try {
                        upload(*account, owner, file, filename, job);
                    } catch (const JobCancelled&) { throw; }
                    catch (const std::invalid_argument&) { throw std::runtime_error("Upload requires a nonempty slice under 500 MiB."); }
                    catch (...) { throw std::runtime_error("Elegoo Cloud could not upload the slice."); }
                });
                result = {{"job", id}, {"name", name}};
            } else if (action == "prepare") {
                lock.unlock();
                result = live.prepare(body);
            } else if (action != "heartbeat") {
                return HttpResponse::error(400, "invalid", "Unknown cloud operation.");
            }
            return HttpResponse{200, "application/json", result.dump(), {{"Cache-Control", "no-store"}}};
        } catch (const std::invalid_argument& e) {
            return HttpResponse::error(409, "refused", e.what());
        } catch (...) {
            return HttpResponse::error(400, "invalid", "Check the selected printer and slice.");
        }
    });

}

}} // namespace Slic3r::Web
