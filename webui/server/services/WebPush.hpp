#pragma once

#include "bambu/PrintEvents.hpp"
#include "http/HttpServer.hpp"

#include <curl/curl.h>
#include <nlohmann/json.hpp>
#include <openssl/ec.h>
#include <openssl/evp.h>
#include <openssl/pem.h>

#include <algorithm>
#include <cstddef>
#include <ctime>
#include <filesystem>
#include <fstream>
#include <memory>
#include <mutex>
#include <stdexcept>
#include <string>
#include <thread>
#include <vector>
#include <iterator>
#include <openssl/bn.h>
#include <openssl/bio.h>
#include <openssl/crypto.h>

namespace Slic3r::Web {

// RFC 8292. Send an empty wake-up, then let the service worker retrieve
// the result through the authenticated API. No filenames go to the provider.
class WebPush {
    using Json = nlohmann::json;
    std::filesystem::path dir;
    std::mutex mutex;
    Json subscriptions = Json::object();
    std::unique_ptr<EVP_PKEY, decltype(&EVP_PKEY_free)> key{nullptr, EVP_PKEY_free};
    std::string public_key;
    std::thread worker;

    static std::string encode(const unsigned char* bytes, size_t count)
    {
        std::string text(4 * ((count + 2) / 3) + 1, '\0');
        text.resize(EVP_EncodeBlock(reinterpret_cast<unsigned char*>(text.data()), bytes, int(count)));
        std::replace(text.begin(), text.end(), '+', '-');
        std::replace(text.begin(), text.end(), '/', '_');
        while (!text.empty() && text.back() == '=') text.pop_back();
        return text;
    }

    static std::string encode(const std::string& text)
    {
        return encode(reinterpret_cast<const unsigned char*>(text.data()), text.size());
    }

    void save()
    {
        std::ofstream out(dir / "subscriptions.tmp");
        out.exceptions(std::ios::failbit | std::ios::badbit);
        out << subscriptions;
        out.close();
        std::filesystem::rename(dir / "subscriptions.tmp", dir / "subscriptions.json");
    }

    static bool supported(const std::string& url)
    {
        if (url.size() > 4096 || url.find_first_not_of("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-._~:/?&=%+") != std::string::npos)
            return false;
        for (auto prefix : {"https://fcm.googleapis.com/", "https://updates.push.services.mozilla.com/",
                            "https://web.push.apple.com/", "https://push.services.mozilla.com/"})
            if (url.rfind(prefix, 0) == 0) return true;
        return false;
    }

    std::string authorization(const std::string& url)
    {
        const Json claims{{"aud", url.substr(0, url.find('/', 8))}, {"exp", std::time(nullptr) + 3600},
                          {"sub", "https://github.com/Aidenir/OrcaSlicer"}};
        const auto token = encode(R"({"typ":"JWT","alg":"ES256"})") + "." + encode(claims.dump());
        std::unique_ptr<EVP_MD_CTX, decltype(&EVP_MD_CTX_free)> md(EVP_MD_CTX_new(), EVP_MD_CTX_free);
        unsigned char signature[128], raw[64];
        size_t length = sizeof(signature);
        if (!md || EVP_DigestSignInit(md.get(), nullptr, EVP_sha256(), nullptr, key.get()) != 1 ||
            EVP_DigestSign(md.get(), signature, &length, reinterpret_cast<const unsigned char*>(token.data()), token.size()) != 1)
            throw std::runtime_error("Push signature failed.");
        const unsigned char* start = signature;
        std::unique_ptr<ECDSA_SIG, decltype(&ECDSA_SIG_free)> sig(d2i_ECDSA_SIG(nullptr, &start, long(length)), ECDSA_SIG_free);
        if (!sig || BN_bn2binpad(ECDSA_SIG_get0_r(sig.get()), raw, 32) != 32 ||
            BN_bn2binpad(ECDSA_SIG_get0_s(sig.get()), raw + 32, 32) != 32)
            throw std::runtime_error("Invalid push signature.");
        return "Authorization: vapid t=" + token + "." + encode(raw, sizeof(raw)) + ", k=" + public_key;
    }

    long send(const std::string& url)
    {
        if (!supported(url)) return 410;
        std::unique_ptr<CURL, decltype(&curl_easy_cleanup)> http(curl_easy_init(), curl_easy_cleanup);
        if (!http) return 0;
        auto* headers = curl_slist_append(nullptr, "TTL: 3600");
        auto* signed_headers = curl_slist_append(headers, authorization(url).c_str());
        if (!signed_headers) { curl_slist_free_all(headers); return 0; }
        std::unique_ptr<curl_slist, decltype(&curl_slist_free_all)> list(signed_headers, curl_slist_free_all);
        auto* c = http.get();
        curl_easy_setopt(c, CURLOPT_URL, url.c_str());
        curl_easy_setopt(c, CURLOPT_HTTPHEADER, list.get());
        curl_easy_setopt(c, CURLOPT_POSTFIELDS, "");
        curl_easy_setopt(c, CURLOPT_NOSIGNAL, 1L);
        curl_easy_setopt(c, CURLOPT_TIMEOUT, 8L);
        if (std::filesystem::exists("/etc/ssl/certs/ca-certificates.crt"))
            curl_easy_setopt(c, CURLOPT_CAINFO, "/etc/ssl/certs/ca-certificates.crt");
        curl_easy_setopt(c, CURLOPT_WRITEFUNCTION, +[](char*, size_t size, size_t n, void*) -> size_t { return size * n; });
        long status = 0;
        if (curl_easy_perform(c) == CURLE_OK)
            curl_easy_getinfo(c, CURLINFO_RESPONSE_CODE, &status);
        return status;
    }

    void run()
    {
        auto& events = print_events;
        for (;;) {
            std::unique_lock lock(events.mutex);
            events.wake.wait(lock, [&]{ return events.stopping || !events.pending.empty(); });
            if (events.stopping) return;
            const auto [id, status] = *events.pending.begin();
            events.pending.erase(id);
            lock.unlock();
            try {
                std::vector<std::string> urls;
                {
                    std::lock_guard guard(mutex);
                    for (auto& [url, entry] : subscriptions.items())
                        if (entry.at("devices").contains(id)) {
                            entry["status"] = status;
                            urls.push_back(url);
                        }
                    if (!urls.empty()) save();
                }
                for (const auto& url : urls) {
                    {
                        std::lock_guard guard(events.mutex);
                        if (events.stopping) return;
                    }
                    const auto code = send(url);
                    if (code == 404 || code == 410) {
                        std::lock_guard guard(mutex);
                        subscriptions.erase(url);
                        save();
                    }
                }
            } catch (const std::exception&) {
                // A failed notification must never interrupt monitoring.
            }
        }
    }

    void initialize()
    {
        namespace fs = std::filesystem;
        if (!public_key.empty()) return;
        fs::create_directories(dir);
#ifndef _WIN32
        fs::permissions(dir, fs::perms::owner_all);
#endif
        const auto path = dir / "key.pem";
        if (fs::exists(path)) {
            std::ifstream in(path, std::ios::binary);
            std::string pem((std::istreambuf_iterator<char>(in)), {});
            std::unique_ptr<BIO, decltype(&BIO_free)> bio(BIO_new_mem_buf(pem.data(), int(pem.size())), BIO_free);
            if (bio) key.reset(PEM_read_bio_PrivateKey(bio.get(), nullptr, nullptr, nullptr));
        } else {
            std::unique_ptr<EVP_PKEY_CTX, decltype(&EVP_PKEY_CTX_free)> ctx(EVP_PKEY_CTX_new_id(EVP_PKEY_EC, nullptr), EVP_PKEY_CTX_free);
            EVP_PKEY* generated = nullptr;
            if (!ctx || EVP_PKEY_keygen_init(ctx.get()) <= 0 ||
                EVP_PKEY_CTX_set_ec_paramgen_curve_nid(ctx.get(), NID_X9_62_prime256v1) <= 0 ||
                EVP_PKEY_keygen(ctx.get(), &generated) <= 0)
                throw std::runtime_error("Cannot generate push key.");
            key.reset(generated);
            std::unique_ptr<BIO, decltype(&BIO_free)> bio(BIO_new(BIO_s_mem()), BIO_free);
            if (!bio || !PEM_write_bio_PrivateKey(bio.get(), key.get(), nullptr, nullptr, 0, nullptr, nullptr))
                throw std::runtime_error("Cannot encode push key.");
            char* bytes = nullptr;
            const auto n = BIO_get_mem_data(bio.get(), &bytes);
            std::ofstream out(path, std::ios::binary);
            out.exceptions(std::ios::failbit | std::ios::badbit);
            out.write(bytes, n);
            out.close();
        }
        unsigned char* point = nullptr;
        if (!key || EVP_PKEY_get1_tls_encodedpoint(key.get(), &point) != 65)
            throw std::runtime_error("Cannot read push key.");
        public_key = encode(point, 65);
        OPENSSL_free(point);
    }

public:
    explicit WebPush(const std::filesystem::path& data) : dir(data / "push")
    {
        try {
            if (std::filesystem::exists(dir / "subscriptions.json")) {
                initialize();
                subscriptions = Json::parse(std::ifstream(dir / "subscriptions.json"));
            }
        } catch (const std::exception&) { subscriptions = Json::object(); }
        worker = std::thread([this]{ run(); });
    }

    ~WebPush()
    {
        {
            std::lock_guard lock(print_events.mutex);
            print_events.stopping = true;
        }
        print_events.wake.notify_one();
        worker.join();
    }

    void add_routes(HttpServer& server)
    {
        server.route("POST", "/api/v1/notifications", [this](const HttpRequest& req) {
            if (req.body.size() > 8192) return HttpResponse::error(400, "invalid", "Invalid subscription.");
            try {
                const auto body = Json::parse(req.body);
                const auto url = body.value("endpoint", "");
                const auto id = body.value("device", "");
                const auto action = body.at("action").get<std::string>();
                std::lock_guard lock(mutex);
                initialize();
                if (action == "key") return HttpResponse::json(200, Json{{"key", public_key}}.dump());
                if (action != "status" && ((action != "subscribe" && action != "unsubscribe") || id.empty()))
                    return HttpResponse::error(400, "invalid", "Invalid subscription action.");
                if (!supported(url) || id.size() > 128)
                    return HttpResponse::error(400, "invalid", "Unsupported push provider.");
                if (action == "subscribe" && !id.empty()) {
                    if ((!subscriptions.contains(url) && subscriptions.size() >= 128) || subscriptions[url]["devices"].size() >= 64)
                        return HttpResponse::error(409, "full", "Subscription limit reached.");
                    subscriptions[url]["devices"][id] = true;
                    save();
                } else if (action == "unsubscribe" && subscriptions.contains(url)) {
                    auto& devices = subscriptions[url]["devices"];
                    devices.erase(id);
                    if (devices.empty()) subscriptions.erase(url);
                    save();
                }
                const auto entry = subscriptions.value(url, Json::object());
                return HttpResponse::json(200, Json{{"enabled", entry.value("devices", Json::object()).contains(id)},
                                                     {"status", entry.value("status", "")}}.dump());
            } catch (const std::exception&) {
                return HttpResponse::error(400, "invalid", "Cannot configure notifications.");
            }
        });
    }
};

} // namespace Slic3r::Web
