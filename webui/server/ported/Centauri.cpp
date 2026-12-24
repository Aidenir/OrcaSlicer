// Ported from src/slic3r/Utils/ElegooLink.cpp
#include "bambu/Centauri.hpp"
#include "events/JobRegistry.hpp"

#include <algorithm>
#include <boost/log/trivial.hpp>
#include <boost/nowide/fstream.hpp>
#include <curl/curl.h>
#include <fstream>
#include <memory>
#include <nlohmann/json.hpp>
#include <openssl/evp.h>
#include <chrono>
#include <stdexcept>
#include <thread>
#include <vector>

namespace Slic3r { namespace Web {
namespace {
using nlohmann::json;

size_t receive(char* data, size_t size, size_t count, void* dest)
{
    auto& out = *static_cast<std::string*>(dest);
    if (out.size() + size * count > 256 * 1024)
        return 0;
    out.append(data, size * count);
    return size * count;
}

// Only the fixed printer endpoints are allowed. Never put the token, URL or
// printer response in a job error, even if the device returns an HTML page.
// The printer answers 429 when upload chunks arrive too fast; wait and send the same chunk again.
// The printer only accepts the chunks of one upload over a single connection (a new connection
// per chunk gets 429, then checksum error 9004), so uploads pass the same `shared` handle to every chunk.
using Handle = std::unique_ptr<CURL, decltype(&curl_easy_cleanup)>;

Handle make_handle()
{
    static const auto init = curl_global_init(CURL_GLOBAL_DEFAULT);
    Handle handle(curl_easy_init(), curl_easy_cleanup);
    if (init != CURLE_OK || !handle)
        throw std::runtime_error("HTTP unavailable.");
    return handle;
}

json request(const std::string& url, const std::vector<std::string>& headers, const char* data = nullptr, size_t size = 0, JobContext* ctx = nullptr, CURL* shared = nullptr)
{
    Handle own(nullptr, curl_easy_cleanup);
    if (!shared)
        own = make_handle();
    auto* curl = shared ? shared : own.get();
    std::string response;
    curl_slist* raw = nullptr;
    for (const auto& field : headers)
        raw = curl_slist_append(raw, field.c_str());
    std::unique_ptr<curl_slist, decltype(&curl_slist_free_all)> list(raw, curl_slist_free_all);
    curl_easy_setopt(curl, CURLOPT_URL, url.c_str());
    curl_easy_setopt(curl, CURLOPT_PROXY, "");
    curl_easy_setopt(curl, CURLOPT_HTTPHEADER, list.get());
    curl_easy_setopt(curl, CURLOPT_NOSIGNAL, 1L);
    curl_easy_setopt(curl, CURLOPT_CONNECTTIMEOUT, 4L);
    curl_easy_setopt(curl, CURLOPT_TIMEOUT, data ? 30L : 6L);
    curl_easy_setopt(curl, CURLOPT_WRITEFUNCTION, receive);
    curl_easy_setopt(curl, CURLOPT_WRITEDATA, &response);
    if (data) {
        curl_easy_setopt(curl, CURLOPT_CUSTOMREQUEST, "PUT");
        curl_easy_setopt(curl, CURLOPT_POSTFIELDSIZE, static_cast<long>(size));
        curl_easy_setopt(curl, CURLOPT_POSTFIELDS, data);
    }
    CURLcode rc = CURLE_OK;
    long status = 0;
    for (int attempt = 0; attempt < 10; ++attempt) {
        response.clear();
        rc = curl_easy_perform(curl);
        status = 0;
        curl_easy_getinfo(curl, CURLINFO_RESPONSE_CODE, &status);
        if (rc != CURLE_OK || status != 429)
            break;
        for (int i = 0; i < 6; ++i) {
            if (ctx)
                ctx->throw_if_cancelled();
            std::this_thread::sleep_for(std::chrono::milliseconds(500));
        }
    }
    if (rc == CURLE_OK && status == 429)
        throw std::runtime_error("The Centauri printer is limiting uploads. Try again in a minute.");
    if (rc != CURLE_OK || status < 200 || status >= 300) {
        BOOST_LOG_TRIVIAL(warning) << "Centauri request failed: curl " << int(rc) << ", http " << status;
        throw std::runtime_error("Cannot reach the Centauri printer. Check LAN mode and access code.");
    }
    const auto result = json::parse(response, nullptr, false);
    if (!result.is_object() || !result.contains("error_code") || result.at("error_code") != 0)
    {
        const auto code = result.is_object() && result.contains("error_code") ? result.at("error_code").dump() : "no reply";
        BOOST_LOG_TRIVIAL(warning) << "Centauri request refused: error_code " << code;
        throw std::runtime_error("The Centauri printer refused the request (error " + code + ").");
    }
    return result;
}
}

std::string centauri_identify(const std::string& ip, const std::string& token)
{
    auto info = request("http://" + ip + "/system/info?X-Token=" + token, {"X-Token: " + token});
    return info.at("system_info").at("sn").get<std::string>();
}

void centauri_upload(const std::filesystem::path& config, const std::string& path, const std::string& name, JobContext& ctx)
{
    const auto printer = nlohmann::json::parse(std::ifstream(config));
    auto ip = printer.at("ip").get<std::string>();
    auto token = printer.at("access_code").get<std::string>();
    if (centauri_identify(ip, token) != printer.at("serial"))
        throw std::runtime_error("Printer identity changed.");
    auto connection = make_handle();
    boost::nowide::ifstream file(path, std::ios::binary | std::ios::ate);
    if (!file || file.tellg() <= 0)
        throw std::runtime_error("No sliced file.");
    const size_t total = size_t(file.tellg());
    std::vector<char> buffer(1024 * 1024);
    std::unique_ptr<EVP_MD_CTX, decltype(&EVP_MD_CTX_free)> md(EVP_MD_CTX_new(), EVP_MD_CTX_free);
    if (!md || !EVP_DigestInit_ex(md.get(), EVP_md5(), nullptr))
        throw std::runtime_error("Cannot compute the required file checksum.");
    std::string hash;
    for (int pass = 0; pass < 2; ++pass) {
        file.seekg(0);
        for (size_t pos = 0; pos < total; pos += buffer.size()) {
            ctx.throw_if_cancelled();
            const auto size = std::min(buffer.size(), total - pos);
            if (!file.read(buffer.data(), size))
                throw std::runtime_error("Failed to read sliced file.");
            if (!pass) {
                if (!EVP_DigestUpdate(md.get(), buffer.data(), size))
                    throw std::runtime_error("Cannot checksum slice.");
                continue;
            }
            ctx.progress(int(95 * pos / total), "Uploading G-code");
            request("http://" + ip + "/upload", {"Content-Type: application/octet-stream", "Expect:",
                "X-File-Name: " + name, "X-File-MD5: " + hash, "X-Token: " + token,
                "Content-Range: bytes " + std::to_string(pos) + "-" + std::to_string(pos + size - 1) + "/" + std::to_string(total)},
                buffer.data(), size, &ctx, connection.get());
        }
        if (!pass) {
            unsigned char bytes[EVP_MAX_MD_SIZE];
            unsigned length = 0;
            if (!EVP_DigestFinal_ex(md.get(), bytes, &length))
                throw std::runtime_error("Cannot checksum slice.");
            for (unsigned i = 0; i < length; ++i) {
                hash += "0123456789abcdef"[bytes[i] >> 4];
                hash += "0123456789abcdef"[bytes[i] & 15];
            }
        }
    }
}

}} // namespace Slic3r::Web
