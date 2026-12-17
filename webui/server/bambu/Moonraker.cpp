#include "Moonraker.hpp"
#include "LanMonitor.hpp"
#include "BambuService.hpp"
#include "events/JobRegistry.hpp"
#include <chrono>
#include <curl/curl.h>
#include <memory>
#include <nlohmann/json.hpp>
#include <stdexcept>
#include <thread>

namespace Slic3r { namespace Web {
namespace {
using nlohmann::json;

size_t collect(char* data, size_t size, size_t count, void* dest)
{
    auto& out = *static_cast<std::string*>(dest);
    if (out.size() + size * count > 1024 * 1024)
        return 0;
    try { out.append(data, size * count); } catch (...) { return 0; }
    return size * count;
}

struct Client {
    std::string ip;
    int port;
    std::string key;
    bool https;
    std::string ca;

    json request(const std::string& endpoint, bool post = false, const std::string& path = {},
                 const std::string& name = {}, JobContext* job = nullptr) const
    {
        std::unique_ptr<CURL, decltype(&curl_easy_cleanup)> handle(curl_easy_init(), curl_easy_cleanup);
        auto set = [&](CURLoption option, auto value) {
            if (!handle || curl_easy_setopt(handle.get(), option, value) != CURLE_OK)
                throw std::runtime_error("Cannot configure Moonraker connection.");
        };
        std::string output;
        const auto url = (https ? "https://" : "http://") + ip + ":" + std::to_string(port) + endpoint;
        if (https && !ca.empty())
            set(CURLOPT_CAINFO, ca.c_str());
        set(CURLOPT_PROXY, "");
        set(CURLOPT_URL, url.c_str());
        set(CURLOPT_CONNECTTIMEOUT_MS, 1800L);
        set(CURLOPT_TIMEOUT_MS, job ? 300000L : 3000L);
        set(CURLOPT_FAILONERROR, 1L);
        set(CURLOPT_WRITEFUNCTION, collect);
        set(CURLOPT_WRITEDATA, &output);
        std::unique_ptr<curl_slist, decltype(&curl_slist_free_all)> headers(
            curl_slist_append(nullptr, ("X-Api-Key: " + key).c_str()), curl_slist_free_all);
        if (!headers)
            throw std::bad_alloc();
        if (!key.empty())
            set(CURLOPT_HTTPHEADER, headers.get());
        std::unique_ptr<curl_mime, decltype(&curl_mime_free)> form(nullptr, curl_mime_free);
        if (job) {
            form.reset(curl_mime_init(handle.get()));
            auto* file = form ? curl_mime_addpart(form.get()) : nullptr;
            if (!file || curl_mime_name(file, "file") || curl_mime_filedata(file, path.c_str()) ||
                curl_mime_filename(file, name.c_str()))
                throw std::runtime_error("Cannot prepare G-code upload.");
            set(CURLOPT_MIMEPOST, form.get());
            set(CURLOPT_NOPROGRESS, 0L);
            set(CURLOPT_XFERINFODATA, job);
            set(CURLOPT_XFERINFOFUNCTION, +[](void* data, curl_off_t, curl_off_t, curl_off_t total, curl_off_t sent) {
                try {
                    auto& ctx = *static_cast<JobContext*>(data);
                    if (total) ctx.progress(50 + int(48 * sent / total), "Uploading to Moonraker");
                    return ctx.cancelled() ? 1 : 0;
                } catch (...) {
                    return 1;
                }
            });
        } else if (post)
            set(CURLOPT_POSTFIELDS, "");
        long status = 0;
        if (curl_easy_perform(handle.get()) || curl_easy_getinfo(handle.get(), CURLINFO_RESPONSE_CODE, &status) ||
            status < 200 || status >= 300)
            throw std::runtime_error("Moonraker request failed.");
        return json::parse(output).at("result");
    }
};

struct UploadClient : BambuLanConfig {
    using BambuLanConfig::BambuLanConfig;
    void upload(const std::string& path, const std::string& name, JobContext& ctx)
    {
        auto result = Client{m_address, m_port, m_code, m_https, m_moon_ca}.request("/server/files/upload", true, path, name, &ctx);
        if (result.at("item").at("path") != name || result.at("item").at("root") != "gcodes")
            throw std::runtime_error("Unexpected Moonraker upload destination.");
    }
};
}

void moonraker_identify(const std::string& ip, int port, const std::string& key, bool https, const std::string& ca)
{
    Client{ip, port, key, https, ca}.request("/printer/info").at("state").get<std::string>();
}

void moonraker_upload(const std::filesystem::path& file, const std::string& path, const std::string& name, JobContext& ctx)
{
    UploadClient(file).upload(path, name, ctx);
}

bool LanMonitor::moonraker_session()
{
    using namespace std::chrono;
    Client client{m_address, m_port, m_code, m_https, m_moon_ca};
    auto next = steady_clock::now();
    while (!m_stop) {
        if (auto request = control.take()) {
            const auto& payload = request->payload;
            const auto endpoint = payload.at(0) == '/' ? payload : "/printer/print/start?filename=" + payload;
            request->sent.set_value(client.request(endpoint, true) == "ok");
        }
        if (steady_clock::now() >= next) {
            auto values = client.request("/printer/objects/query?print_stats&extruder&heater_bed&display_status&webhooks").at("status");
            auto stats = values.at("print_stats");
            const auto state = stats.at("state").get<std::string>();
            const auto status = values.at("webhooks").at("state") != "ready" ? "FAILED" :
                state == "printing" ? "RUNNING" : state == "paused" ? "PAUSE" : state == "complete" ? "FINISH" :
                state == "standby" || state == "cancelled" ? "IDLE" : "FAILED";
            json report = {{"command", "push_status"}, {"gcode_state", status},
                {"mc_percent", int(values.value("display_status", json::object()).value("progress", 0.0) * 100)},
                {"subtask_name", stats.value("filename", "")}};
            for (std::string key : {"extruder", "heater_bed"}) {
                if (!values.contains(key)) continue;
                std::string prefix = key == "extruder" ? "nozzle" : "bed";
                report[prefix + "_temper"] = values.at(key).at("temperature");
                report[prefix + "_target_temper"] = values.at(key).at("target");
            }
            m_service.receive_report({{"print", report}});
            next = steady_clock::now() + seconds(2);
        }
        std::this_thread::sleep_for(milliseconds(80));
    }
    return false;
}
}}
