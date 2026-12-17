#include "Storage.hpp"
#include "events/JobRegistry.hpp"

#include <boost/asio/ip/address_v4.hpp>
#include <boost/filesystem/operations.hpp>
#include <boost/nowide/fstream.hpp>
#include <curl/curl.h>
#include <fstream>
#include <algorithm>
#include <sstream>
#include <boost/algorithm/string/predicate.hpp>
#include <memory>

namespace Slic3r { namespace Web {

BambuLanConfig::BambuLanConfig(const std::filesystem::path& file)
{
    namespace fs = std::filesystem;
#ifndef _WIN32
    const auto perms = fs::status(file).permissions();
    if ((perms & (fs::perms::group_all | fs::perms::others_all)) != fs::perms::none)
        throw std::invalid_argument("Storage configuration must be private.");
#endif
    std::ifstream input(file);
    const auto config = nlohmann::json::parse(input);
    m_model = config.at("model_id").get<std::string>();
    m_name = config.at("name").get<std::string>();
    m_serial = config.at("serial").get<std::string>();
    m_code = config.at("access_code").get<std::string>();
    m_address = boost::asio::ip::make_address_v4(config.at("ip").get<std::string>()).to_string();
    m_ca = fs::canonical(file.parent_path() / fs::u8path(config.at("ca_file").get<std::string>())).u8string();
    const auto port = config.value("port", nlohmann::json(990));
    if (!port.is_number_integer() || port < 1 || port > 65535 || m_name.empty() || m_name.size() > 80 ||
        m_serial.empty() || m_serial.size() > 63 || m_serial.find_first_not_of("0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz") != std::string::npos ||
        (m_code.empty() && m_model != "moonraker") || m_code.find_first_of("\r\n\0", 0, 3) != std::string::npos)
        throw std::invalid_argument("Invalid storage configuration.");
    m_port = port.get<int>();
    if (m_model == "moonraker") {
        m_https = config.value("https", false);
        m_moon_ca = config.value("moon_ca", "");
    }
    const auto mqtt_port = config.value("mqtt_port", nlohmann::json(8883));
    if (!mqtt_port.is_number_integer() || mqtt_port < 1 || mqtt_port > 65535)
        throw std::invalid_argument("Invalid MQTT port.");
    m_mqtt_port = mqtt_port.get<int>();
}

BambuStorage::BambuStorage(const std::filesystem::path& file) : BambuLanConfig(file)
{
    static const auto init = curl_global_init(CURL_GLOBAL_DEFAULT);
    if (init != CURLE_OK)
        throw std::runtime_error("Cannot initialize FTPS.");
}

static int progress(void* userdata, curl_off_t, curl_off_t, curl_off_t total, curl_off_t sent) noexcept
{
    auto& ctx = *static_cast<JobContext*>(userdata);
    try {
        if (ctx.cancelled())
            return 1;
        if (total > 0)
            ctx.progress(55 + int(44.0 * sent / total), "Uploading to printer storage");
        return 0;
    } catch (...) {
        return 1;
    }
}

static size_t read_archive(char* buffer, size_t size, size_t count, void* userdata) noexcept
{
    auto& input = *static_cast<boost::nowide::ifstream*>(userdata);
    input.read(buffer, size * count);
    return input.bad() ? CURL_READFUNC_ABORT : static_cast<size_t>(input.gcount());
}

template<class Setup>
void BambuStorage::transfer(const std::string& path, JobContext& ctx, Setup setup) const
{
    ctx.throw_if_cancelled();
    const auto target = m_serial + ":" + std::to_string(m_port);
    const auto entry = target + ":" + m_address;
    const auto url = "ftps://" + target + "/" + path;
    using List = std::unique_ptr<curl_slist, decltype(&curl_slist_free_all)>;
    List hosts(curl_slist_append(nullptr, entry.c_str()), curl_slist_free_all);
    if (!hosts)
        throw std::bad_alloc();
    std::unique_ptr<CURL, decltype(&curl_easy_cleanup)> handle(curl_easy_init(), curl_easy_cleanup);
    auto set = [&](CURLoption key, auto value) {
        if (!handle || curl_easy_setopt(handle.get(), key, value) != CURLE_OK)
            throw std::runtime_error("Cannot configure the FTPS transfer.");
    };
    set(CURLOPT_URL, url.c_str());
    set(CURLOPT_RESOLVE, hosts.get());
    set(CURLOPT_PROXY, "");
    set(CURLOPT_FTP_SKIP_PASV_IP, 1L);
    set(CURLOPT_CAINFO, m_ca.c_str());
    set(CURLOPT_USE_SSL, long(CURLUSESSL_ALL));
    set(CURLOPT_USERNAME, "bblp");
    set(CURLOPT_PASSWORD, m_code.c_str());
    set(CURLOPT_CONNECTTIMEOUT, 10L);
    set(CURLOPT_TIMEOUT, 1800L);
    set(CURLOPT_LOW_SPEED_LIMIT, 1L);
    set(CURLOPT_LOW_SPEED_TIME, 30L);
    set(CURLOPT_NOSIGNAL, 1L);
    set(CURLOPT_NOPROGRESS, 0L);
    set(CURLOPT_XFERINFOFUNCTION, progress);
    set(CURLOPT_XFERINFODATA, &ctx);
    setup(set);
    const auto status = curl_easy_perform(handle.get());
    if (status != CURLE_OK) {
        ctx.throw_if_cancelled();
        throw std::runtime_error(std::string("Printer storage transfer failed. ") + curl_easy_strerror(status));
    }
}

std::string BambuStorage::upload(const std::string& archive, int plate, JobContext& ctx) const
{
    ctx.throw_if_cancelled();
    boost::nowide::ifstream input(archive, std::ios::binary | std::ios::ate);
    const auto bytes = input.tellg();
    if (bytes <= 0 || !input.seekg(0))
        throw std::runtime_error("Cannot read the sliced plate.");
    const auto stem = "Orca_plate_" + std::to_string(plate + 1) + "_" +
                      boost::filesystem::unique_path("%%%%%%%%%%%%").string();
    const auto name = stem + ".gcode.3mf";
    // A partial upload must never look like a printable archive.
    using List = std::unique_ptr<curl_slist, decltype(&curl_slist_free_all)>;
    List rename(curl_slist_append(nullptr, ("RNFR " + stem + ".part").c_str()), curl_slist_free_all);
    if (!rename || !curl_slist_append(rename.get(), ("RNTO " + name).c_str()))
        throw std::bad_alloc();
    ctx.progress(55, "Connecting to printer storage");
    transfer(stem + ".part", ctx, [&](auto set) {
        set(CURLOPT_UPLOAD, 1L);
        set(CURLOPT_READFUNCTION, read_archive);
        set(CURLOPT_READDATA, &input);
        set(CURLOPT_INFILESIZE_LARGE, static_cast<curl_off_t>(bytes));
        set(CURLOPT_POSTQUOTE, rename.get());
    });
    return name;
}

static size_t read_listing(char* data, size_t size, size_t count, void* opaque) noexcept
{
    auto& listing = *static_cast<std::string*>(opaque);
    const size_t bytes = size * count;
    if (bytes > 512 * 1024 - listing.size())
        return 0;
    try {
        listing.append(data, bytes);
        return bytes;
    } catch (...) {
        return 0;
    }
}

std::string BambuStorage::file(bool timelapse, const std::string& name, bool remove, JobContext& ctx) const
{
    const auto files = list(timelapse, ctx);
    if (!std::binary_search(files.begin(), files.end(), name))
        throw std::invalid_argument("File no longer available.");
    std::string folder = timelapse ? "timelapse/" : "";
    if (remove) {
        std::unique_ptr<curl_slist, decltype(&curl_slist_free_all)> commands(
            curl_slist_append(nullptr, ("DELE " + folder + name).c_str()), curl_slist_free_all);
        if (!commands) throw std::bad_alloc();
        transfer("", ctx, [&](auto set) {
            set(CURLOPT_NOBODY, 1L);
            set(CURLOPT_QUOTE, commands.get());
        });
        return {};
    }
    std::string data;
    std::unique_ptr<char, decltype(&curl_free)> escaped(curl_easy_escape(nullptr, name.c_str(), 0), curl_free);
    if (!escaped) throw std::bad_alloc();
    transfer(folder + escaped.get(), ctx, [&](auto set) {
        set(CURLOPT_WRITEDATA, &data);
        set(CURLOPT_WRITEFUNCTION, +[](char* ptr, size_t size, size_t count, void* output) -> size_t {
            auto& out = *static_cast<std::string*>(output);
            if (out.size() + size * count > 256u * 1024 * 1024) return 0;
            try { out.append(ptr, size * count); } catch (...) { return 0; }
            return size * count;
        });
    });
    return data;
}

std::vector<std::string> BambuStorage::list(bool timelapse, JobContext& ctx) const
{
    std::string listing;
    ctx.progress(5, "Reading printer storage");
    transfer(timelapse ? "timelapse/" : "", ctx, [&](auto set) {
        set(CURLOPT_TIMEOUT, 30L);
        set(CURLOPT_DIRLISTONLY, 1L);
        set(CURLOPT_WRITEFUNCTION, read_listing);
        set(CURLOPT_WRITEDATA, &listing);
    });
    std::vector<std::string> files;
    std::istringstream input(listing);
    std::string name;
    while (std::getline(input, name)) {
        if (!name.empty() && name.back() == '\r')
            name.pop_back();
        if (name.empty() || name.front() == '.' || name.size() > 255 ||
            name.find_first_of("/\\") != std::string::npos ||
            std::any_of(name.begin(), name.end(), [](unsigned char ch) { return ch < 32 || ch == 127; }))
            continue;
        const bool include = timelapse ? boost::iends_with(name, ".mp4") || boost::iends_with(name, ".avi") :
                                        boost::iends_with(name, ".3mf") || boost::iends_with(name, ".gcode");
        if (include)
            files.push_back(name);
    }
    std::sort(files.begin(), files.end());
    files.erase(std::unique(files.begin(), files.end()), files.end());
    return files;
}

}} // namespace Slic3r::Web
