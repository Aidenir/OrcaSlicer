#include "ModelLinks.hpp"
#include "http/HttpServer.hpp"

#include <algorithm>
#include <chrono>
#include <cstddef>
#include <filesystem>
#include <map>
#include <memory>
#include <mutex>
#include <string>
#include <utility>
#include <curl/curl.h>
#include <openssl/rand.h>

namespace Slic3r::Web {
namespace {
using nlohmann::json;
using Clock                  = std::chrono::steady_clock;
const std::string bambu      = "https://api.bambulab.com/v1/";
const std::string printables = "https://api.printables.com/graphql/";
const std::string thing      = "https://api.thingiverse.com/";
struct Denied
{};
struct Invalid
{};
struct SignInRequired
{};

bool digits(const std::string& value)
{ return !value.empty() && value.size() <= 16 && value.find_first_not_of("0123456789") == std::string::npos; }

bool safe_token(const std::string& value)
{
    return !value.empty() && value.size() <= 16384 &&
           std::all_of(value.begin(), value.end(), [](unsigned char ch) { return ch > 32 && ch < 127 && ch != ';'; });
}

// Never accept a download URL from the browser. Restrict signed URLs and each redirect
// to the corresponding provider's file hosts. Signed query strings must stay byte exact.
bool file_url(const std::string& site, const std::string& url)
{
    if (url.compare(0, 8, "https://") || url.size() > 16384 || url.find_first_of("\\\r\n\t ") != std::string::npos)
        return false;
    const auto slash = url.find('/', 8);
    if (slash == std::string::npos)
        return false;
    const auto host = url.substr(8, slash - 8);
    if (host.find_first_not_of("abcdefghijklmnopqrstuvwxyz0123456789.-") != std::string::npos)
        return false;
    auto domain = [&](const std::string& suffix) {
        return host == suffix ||
               (host.size() > suffix.size() && host.compare(host.size() - suffix.size() - 1, suffix.size() + 1, "." + suffix) == 0);
    };
    if (site == "thingiverse")
        return domain("thingiverse.com") || domain("makerbot.com");
    if (site == "printables")
        return domain("printables.com") || domain("prusaprinters.org");
    return host == "makerworld.bblmw.com" || host == "public-cdn.bblmw.com" || domain("bambulab.com") || domain("makerworld.com") ||
           (domain("amazonaws.com") && (host.rfind("s3.", 0) == 0 || host.find(".s3.") != std::string::npos));
}

struct Buffer
{
    std::string bytes;
    size_t max;
    static size_t write(char* data, size_t size, size_t count, void* context)
    {
        auto& self = *static_cast<Buffer*>(context);
        if (size && count > (self.max - self.bytes.size()) / size)
            return 0;
        try {
            self.bytes.append(data, size * count);
        } catch (...) {
            return 0;
        }
        return size * count;
    }
};

std::string https(const std::string& url, const std::string& bearer, const json& body, bool binary)
{
    static const auto init = curl_global_init(CURL_GLOBAL_DEFAULT);
    std::unique_ptr<CURL, decltype(&curl_easy_cleanup)> handle(curl_easy_init(), curl_easy_cleanup);
    auto* c = handle.get();
    if (init != CURLE_OK || !c)
        throw Denied{};
    Buffer out{{}, binary ? 64u << 20 : 4u << 20};
    auto set = [c](CURLoption key, auto value) {
        if (curl_easy_setopt(c, key, value) != CURLE_OK)
            throw Denied{};
    };
#ifdef __linux__
    for (auto file : {"/etc/ssl/certs/ca-certificates.crt", "/etc/pki/tls/certs/ca-bundle.crt", "/etc/ssl/ca-bundle.pem"})
        if (std::filesystem::is_regular_file(file)) {
            set(CURLOPT_CAINFO, file);
            break;
        }
#endif
    set(CURLOPT_USERAGENT, "OrcaSlicer-WebUI/1.0");
    set(CURLOPT_PROXY, "");
    set(CURLOPT_WRITEFUNCTION, Buffer::write);
    set(CURLOPT_WRITEDATA, &out);
    set(CURLOPT_CONNECTTIMEOUT, 8L);
    set(CURLOPT_TIMEOUT, binary ? 60L : 18L);
    set(CURLOPT_NOSIGNAL, 1L);
    set(CURLOPT_PATH_AS_IS, 1L);
    set(CURLOPT_ACCEPT_ENCODING, "");
    auto run = [&](const std::string& target) {
        set(CURLOPT_URL, target.c_str());
        out.bytes.clear();
        long status = 0;
        if (curl_easy_perform(c) != CURLE_OK || curl_easy_getinfo(c, CURLINFO_RESPONSE_CODE, &status) != CURLE_OK)
            throw Denied{};
        return status;
    };
    using List = std::unique_ptr<curl_slist, decltype(&curl_slist_free_all)>;
    List headers(curl_slist_append(nullptr, "Accept: */*"), curl_slist_free_all);
    auto header = [&](const std::string& value) {
        if (!headers || !curl_slist_append(headers.get(), value.c_str()))
            throw Denied{};
    };
    if (!bearer.empty())
        header("Authorization: Bearer " + bearer);
    auto cookie = [&](const std::string& name) {
        curl_slist* raw = nullptr;
        if (curl_easy_getinfo(c, CURLINFO_COOKIELIST, &raw) != CURLE_OK)
            throw Denied{};
        List cookies(raw, curl_slist_free_all);

        for (auto* it = raw; it; it = it->next) {
            const std::string line = it->data;
            if (line.find("\t" + name + "\t") != std::string::npos)
                return line.substr(line.rfind('\t') + 1);
        }
        return std::string();
    };
    const bool tfa = url == "https://bambulab.com/api/sign-in/tfa";
    if (tfa) {
        set(CURLOPT_COOKIEFILE, "");
        if (run("https://bambulab.com/api/csrf") != 200)
            throw Denied{};
        const auto csrf = cookie("bbl_csrf_token");
        if (!safe_token(csrf))
            throw Denied{};
        header("x-bbl-csrf-token: " + csrf);
    }
    const auto payload = body.dump();
    if (!body.is_null()) {
        header("Content-Type: application/json");
        set(CURLOPT_POSTFIELDS, payload.c_str());
    }
    set(CURLOPT_HTTPHEADER, headers.get());
    auto status = run(url);
    // Thingiverse's authenticated download endpoint redirects to its CDN.
    if (binary && status >= 300 && status < 400 && url.rfind(thing, 0) == 0) {
        char* dest = nullptr;
        if (curl_easy_getinfo(c, CURLINFO_REDIRECT_URL, &dest) != CURLE_OK || !dest || !file_url("thingiverse", dest))
            throw Denied{};
        const std::string next(dest);
        set(CURLOPT_HTTPHEADER, static_cast<curl_slist*>(nullptr));
        status = run(next);
    }
    if (tfa && status == 200) {
        const auto token = cookie("token");
        if (!token.empty())
            return json{{"accessToken", token}}.dump();
    }
    if (status == 401 && !binary && url.rfind(bambu, 0) == 0)
        throw SignInRequired{};
    if (status != 200 || out.bytes.empty())
        throw Denied{};
    return std::move(out.bytes);
}

std::string key()
{
    unsigned char bytes[32];
    if (RAND_bytes(bytes, sizeof(bytes)) != 1)
        throw Denied{};
    std::string id;
    for (auto b : bytes) {
        id += "0123456789abcdef"[b >> 4];
        id += "0123456789abcdef"[b & 15];
    }
    return id;
}

struct Session
{
    std::string site, token, email, challenge;
    Clock::time_point expires;
};

struct Connections
{
    std::mutex mutex;
    std::map<std::string, Session> sessions;
    Session get(const std::string& site, const std::string& id, bool remove = false)
    {
        std::lock_guard lock(mutex);
        auto it = sessions.find(id);
        if (it == sessions.end() || it->second.site != site || it->second.expires <= Clock::now())
            throw SignInRequired{};
        auto value = it->second;
        if (remove)
            sessions.erase(it);
        return value;
    }
    json store(Session session)
    {
        std::lock_guard lock(mutex);
        for (auto it = sessions.begin(); it != sessions.end();)
            if (it->second.expires <= Clock::now())
                it = sessions.erase(it);
            else
                ++it;
        if (sessions.size() >= 128)
            throw Denied{};
        const auto id    = key();
        const bool ready = !session.token.empty();
        const auto state = ready ? "connected" : session.challenge.empty() ? "email" : "totp";
        session.expires  = Clock::now() + (ready ? std::chrono::hours(12) : std::chrono::minutes(10));
        sessions.emplace(id, std::move(session));
        return {{"session", id}, {"state", state}};
    }
};

std::string identifier(const json& obj, const char* field)
{
    const auto& id = obj.at(field);
    return id.is_string() ? id.get<std::string>() : id.dump();
}

json connect(const ModelFetch& fetch, Connections& connections, const std::string& site, const json& input)
{
    Session next{};
    next.site = site;
    if (input.contains("token"))
        next.token = input.at("token").get<std::string>();
    else {
        if (site != "makerworld")
            throw Invalid{};
        auto url = bambu + "user-service/user/login";
        json body;
        if (input.contains("code")) {
            const auto code = input.at("code").get<std::string>();
            if (!digits(code) || code.size() != 6)
                throw Invalid{};
            const auto pending = connections.get(site, input.at("session").get<std::string>());
            if (pending.email.empty() || !pending.token.empty())
                throw Invalid{};
            if (pending.challenge.empty())
                body = {{"account", pending.email}, {"code", code}};
            else {
                url  = "https://bambulab.com/api/sign-in/tfa";
                body = {{"tfaKey", pending.challenge}, {"tfaCode", code}};
            }
        } else {
            next.email          = input.at("email").get<std::string>();
            const auto password = input.at("password").get<std::string>();
            if (next.email.empty() || password.empty())
                throw Invalid{};
            body = {{"account", next.email}, {"password", password}};
        }
        const auto reply = json::parse(fetch(url, "", body, false));

        const auto mode = reply.value("loginType", "");
        if (mode != "verifyCode" && reply.contains("tfaKey") && reply.at("tfaKey").is_string())
            next.challenge = reply.at("tfaKey").get<std::string>();
        if (!next.email.empty() && (mode == "verifyCode" || !next.challenge.empty())) {
            return connections.store(std::move(next));
        }
        next.token = reply.value("accessToken", reply.value("token", ""));
        if (input.contains("code") && safe_token(next.token))
            connections.get(site, input.at("session").get<std::string>(), true);
        next.email.clear();
    }
    if (!safe_token(next.token))
        throw Denied{};
    return connections.store(std::move(next));
}

HttpResponse models(
    const ModelFetch& fetch, const std::string& site, const std::string& token, const std::string& id, const std::string& selected)
{
    std::string title, url, access;
    json files = json::array();
    // Listings expose public thumbnails even when obtaining a model requires sign-in.
    // Send only provider CDN paths, never signed URLs or arbitrary user-supplied hosts.
    auto image = [](const json& entry, const char* field, const std::string& prefix) -> std::string {
        if (!entry.contains(field) || !entry[field].is_string())
            return {};
        const auto& value = entry[field].get_ref<const std::string&>();
        if (value.size() > 2048 || value.rfind(prefix, 0) != 0 || value.find_first_of("?#\\\r\n") != std::string::npos ||
            value.find("..") != std::string::npos)
            return {};
        return value;
    };
    auto add = [&](const std::string& file, std::string name, const json& size, const std::string& preview) {
        if (!digits(file) || name.empty() || name.size() > 512 || name.find_first_of("/\\\r\n") != std::string::npos)
            return false;
        json item{{"id", file}, {"name", name}};
        if (size.is_number_unsigned())
            item["size"] = size;
        if (!preview.empty())
            item["preview"] = preview;
        files.push_back(item);
        return file == selected;
    };
    if (site == "printables") {
        auto graphql = [&](const std::string& query, const json& variables) {
            return json::parse(fetch(printables, token, {{"query", query}, {"variables", variables}}, false)).at("data").get<json>();
        };
        auto model = graphql("query Model($id: ID!) { print(id:$id) { name stls { id name fileSize filePreviewPath } } }", {{"id", id}}).at("print");
        title      = model.at("name");
        for (const auto& entry : model.at("stls")) {
            auto preview = image(entry, "filePreviewPath", "media/prints/");
            if (!preview.empty())
                preview = "https://media.printables.com/" + preview;
            if (add(identifier(entry, "id"), entry.at("name"), entry.at("fileSize"), preview)) {
                auto link = graphql("mutation File($id:ID!,$print:ID!){getDownloadLink(id:$id, printId:$print, "
                                    "fileType:stl,source:model_detail){ok output{link}}}",
                                    {{"id", selected}, {"print", id}});
                url       = link.at("getDownloadLink").at("output").at("link");
                break;
            }
        }
    } else if (site == "makerworld") {
        const auto model = json::parse(fetch(bambu + "design-service/design/" + id, "", nullptr, false));
        title            = model.at("title");
        for (const auto& entry : model.at("instances")) {
            const auto instance = identifier(entry, "id");
            std::string name    = entry.value("title", "");
            std::replace_if(name.begin(), name.end(), [](char c) { return c == '/' || c == '\\'; }, '-');
            const std::string cdn = "https://makerworld.bblmw.com/makerworld/";
            std::string preview;
            const json::json_pointer thumbnail("/extention/modelInfo/plates/0/thumbnail");
            if (entry.contains(thumbnail))
                preview = image(entry.at(thumbnail), "url", cdn);
            if (preview.empty())
                preview = image(entry, "cover", cdn);
            if (add(instance, name + " (" + instance + ").3mf", nullptr, preview)) {
                if (token.empty())
                    throw SignInRequired{};
                // The public instance ID and internal profile ID are different.
                // Prefer the instance manifest. Older profiles may only have an IoT URL.
                const auto manifest = json::parse(fetch(bambu + "design-service/instance/" + instance + "/f3mf?type=download",
                                                        token, nullptr, false));
                if (manifest.contains("url") && manifest["url"].is_string())
                    url = manifest["url"].get<std::string>();
                if (!url.empty())
                    break;
                const auto profile = identifier(entry, "profileId");
                const auto mid     = model.at("modelId").get<std::string>();
                if (!digits(profile) || mid.empty() ||
                    mid.find_first_not_of("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-") != std::string::npos)
                    throw Denied{};
                url = json::parse(fetch(bambu + "iot-service/api/user/profile/" + profile + "?model_id=" + mid, token, nullptr, false))
                          .at("url");
                break;
            }
        }
    } else {
        const auto base = thing + "things/" + id;
        const auto list = json::parse(fetch(base + "/files?per_page=100", token, nullptr, false));
        if (!list.is_array())
            throw Denied{};
        title = "Thingiverse " + id;
        for (const auto& entry : list) {
            const auto preview = image(entry, "thumbnail", "https://cdn.thingiverse.com/");
            if (add(identifier(entry, "id"), entry.at("name"), entry.value("size", json(nullptr)), preview)) {
                url = entry.value("download_url", "");
                if (url.empty())
                    url = entry.value("public_url", "");
                if (url.rfind(base + "/files/" + selected + "/download", 0) == 0)
                    access = token;
                break;
            }
        }
    }
    if (selected.empty())
        return HttpResponse::json(200, json{{"title", title}, {"files", files}}.dump());
    if (!file_url(site, url))
        throw Denied{};
    auto bytes       = fetch(url, access, nullptr, true);
    const auto first = bytes.find_first_not_of(" \r\n\t");
    if (first == std::string::npos || bytes[first] == '{' || bytes.compare(first, 5, "<html") == 0 ||
        bytes.compare(first, 9, "<!DOCTYPE") == 0)
        throw Denied{};
    return {200, "application/octet-stream", std::move(bytes), {{"Cache-Control", "no-store"}}};
}
} // namespace

void register_model_links(HttpServer& server, ModelFetch fetch)
{
    if (!fetch)
        fetch = https;
    auto connections = std::make_shared<Connections>();
    server.route("POST", "/api/v1/model-links", [fetch, connections](const HttpRequest& req) {
        try {
            if (req.body.size() > 24576)
                throw Invalid{};
            const auto input = json::parse(req.body, nullptr, false);
            if (!input.is_object())
                throw Invalid{};
            const auto site   = input.value("site", "");
            const auto action = input.value("action", "");
            if (site != "thingiverse" && site != "makerworld" && site != "printables")
                throw Invalid{};
            if (action == "connect") {
                auto reply = HttpResponse::json(200, connect(fetch, *connections, site, input).dump());
                reply.headers.emplace_back("Cache-Control", "no-store");
                return reply;
            }
            const auto session = input.value("session", "");
            if (action == "disconnect") {
                try {
                    connections->get(site, session, true);
                } catch (const SignInRequired&) {}
                return HttpResponse::json(200, "{}");
            }
            const auto id   = input.value("id", "");
            const auto file = input.value("file", "");
            if (!digits(id) || !(action == "list" || (action == "download" && digits(file))))
                throw Invalid{};
            std::string token;
            if (!session.empty()) {
                token = connections->get(site, session).token;
                if (token.empty())
                    throw Denied{};
            }
            return models(fetch, site, token, id, action == "list" ? "" : file);
        } catch (const SignInRequired&) {
            // HTTP 401 belongs to the Web UI session, independent of provider credentials.
            return HttpResponse::error(403, "provider_login", "Sign in to the model provider.");
        } catch (const Invalid&) {
            return HttpResponse::error(400, "invalid", "Invalid model request.");
        } catch (...) {
            // Provider errors can contain credentials and signed URLs.
            return HttpResponse::error(502, "provider", "Model provider unavailable or sign-in required.");
        }
    });
}
} // namespace Slic3r::Web
