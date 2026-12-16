// Ported from src/slic3r/GUI/GUI_App.cpp
// Ported from src/slic3r/Utils/BBLNetworkPlugin.cpp
// Ported from src/slic3r/Utils/BBLPrinterAgent.cpp
#include "bambu/PluginHost.hpp"
#include "bambu/Control.hpp"
#include "bambu/BambuService.hpp"

#include <stdexcept>

#if defined(__linux__) && defined(__x86_64__)
#include "slic3r/Utils/BBLNetworkPlugin.hpp"
#include <curl/curl.h>
#include <miniz/miniz.h>
#include <nlohmann/json.hpp>
#include <chrono>
#include <csignal>
#include <cstdlib>
#include <cerrno>
#include <utility>
#include <dlfcn.h>
#include <fcntl.h>
#include <fstream>
#include <memory>
#include <poll.h>
#include <string>
#include <sys/socket.h>
#include <sys/wait.h>
#include <unistd.h>
#endif

namespace Slic3r { namespace Web {

#if defined(__linux__) && defined(__x86_64__)
namespace fs = std::filesystem;
using nlohmann::json;

namespace {
// The plugin owns a single LAN session and process-global callbacks. Keep one
// worker per printer, and only use the ABI whose signatures we compile against.
constexpr char series[] = "02.08.04";

fs::path library(const fs::path& data)
{
    return data / "plugins" / (std::string("libbambu_networking_") + series + ".so");
}

std::string download(const std::string& url, size_t limit)
{
    struct Buffer { std::string bytes; size_t limit; } buffer{{}, limit};
    auto append = +[](char* data, size_t size, size_t count, void* context) -> size_t {
        auto& buf = *static_cast<Buffer*>(context);
        if (size * count > buf.limit - buf.bytes.size())
            return 0;
        buf.bytes.append(data, size * count);
        return size * count;
    };
    using Headers = std::unique_ptr<curl_slist, decltype(&curl_slist_free_all)>;
    Headers headers(curl_slist_append(nullptr, "X-BBL-OS-Type: linux"), curl_slist_free_all);
    std::unique_ptr<CURL, decltype(&curl_easy_cleanup)> http(curl_easy_init(), curl_easy_cleanup);
    if (!headers || !http || curl_easy_setopt(http.get(), CURLOPT_URL, url.c_str()) ||
        curl_easy_setopt(http.get(), CURLOPT_HTTPHEADER, headers.get()) ||
        curl_easy_setopt(http.get(), CURLOPT_WRITEFUNCTION, append) ||
        curl_easy_setopt(http.get(), CURLOPT_WRITEDATA, &buffer) ||
        curl_easy_setopt(http.get(), CURLOPT_CONNECTTIMEOUT, 10L) ||
        curl_easy_setopt(http.get(), CURLOPT_TIMEOUT, 90L) ||
        curl_easy_setopt(http.get(), CURLOPT_FAILONERROR, 1L) || curl_easy_perform(http.get()))
        throw std::runtime_error("Plugin download failed.");
    return std::move(buffer.bytes);
}

template<class T> T symbol(void* lib, const char* name)
{
    auto fn = reinterpret_cast<T>(dlsym(lib, name));
    if (!fn)
        throw std::runtime_error("Incompatible plugin.");
    return fn;
}
} // namespace

bool plugin_installed(const fs::path& data)
{
    return fs::is_regular_file(library(data));
}

void install_plugin(const fs::path& data)
{
    auto info = json::parse(download(std::string("https://api.bambulab.com/v1/iot-service/api/slicer/resource?slicer/plugins/cloud=")
                                     + series + ".00", 1024 * 1024));
    const auto& item = info.at("resources").at(0);
    const auto url = item.at("url").get<std::string>();
    if (info.at("message") != "success" || item.at("type") != "slicer/plugins/cloud" ||
        network_plugin_series(item.at("version").get<std::string>()) != series ||
        url.rfind("https://public-cdn.bblmw.com/", 0) != 0)
        throw std::runtime_error("Unexpected plugin resource.");
    const auto archive = download(url, 128 * 1024 * 1024);
    mz_zip_archive zip{};
    if (!mz_zip_reader_init_mem(&zip, archive.data(), archive.size(), 0))
        throw std::runtime_error("Invalid plugin archive.");
    std::unique_ptr<mz_zip_archive, decltype(&mz_zip_reader_end)> reader(&zip, mz_zip_reader_end);
    // Never unpack paths supplied by the archive, or install camera libraries.
    const auto index = mz_zip_reader_locate_file(&zip, "libbambu_networking.so", nullptr, MZ_ZIP_FLAG_IGNORE_PATH);
    mz_zip_archive_file_stat stat{};
    if (index < 0 || !mz_zip_reader_file_stat(&zip, index, &stat) || stat.m_uncomp_size > 96 * 1024 * 1024)
        throw std::runtime_error("Missing network library.");
    std::string bytes(stat.m_uncomp_size, '\0');
    if (!mz_zip_reader_extract_to_mem(&zip, index, bytes.data(), bytes.size(), 0) || bytes.compare(0, 4, "\177ELF") != 0)
        throw std::runtime_error("Invalid network library.");
    auto file = library(data);
    fs::create_directories(file.parent_path());
    const auto temp = file.string() + ".part";
    try {
        std::ofstream out(temp, std::ios::binary);
        out.exceptions(std::ios::badbit | std::ios::failbit);
        out.write(bytes.data(), bytes.size());
        out.close();
        fs::rename(temp, file);
    } catch (...) {
        fs::remove(temp);
        throw;
    }
}

// FD 0 is a private socket. Keep vendor diagnostics off the HTTP server's
// standard streams. Never pass access codes through argv or the environment.
int plugin_worker(const fs::path& file)
{
    try {
        auto dir = file.parent_path();
        auto config = json::parse(std::ifstream(file));
        std::string serial = config.at("serial");
        auto lib = dlopen(library(dir.parent_path().parent_path()).c_str(), RTLD_NOW | RTLD_LOCAL);
        if (!lib || network_plugin_series(symbol<func_get_version>(lib, "bambu_network_get_version")()) != series)
            return 1;
        auto agent = symbol<func_create_agent>(lib, "bambu_network_create_agent")(dir.string());
        if (!agent)
            return 1;
        symbol<func_set_config_dir>(lib, "bambu_network_set_config_dir")(agent, dir.string());
        auto certs = fs::path(config.at("ca_file").get<std::string>()).parent_path();
        symbol<func_set_cert_file>(lib, "bambu_network_set_cert_file")(agent, certs.string(), "slicer_base64.cer");
        symbol<func_track_enable>(lib, "bambu_network_track_enable")(agent, false);
        symbol<func_set_queue_on_main_fn>(lib, "bambu_network_set_queue_on_main_fn")(agent, [](auto task) { task(); });
        symbol<func_set_on_local_connect_fn>(lib, "bambu_network_set_on_local_connect_fn")(agent,
            [](int status, std::string, std::string) {
                char event = status == ConnectStatusOk ? 'W' : status == ConnectStatusFailed ? 'R' : 'L';
                send(0, &event, 1, MSG_NOSIGNAL);
            });
        symbol<func_set_on_local_message_fn>(lib, "bambu_network_set_on_local_message_fn")(agent,
            [serial](std::string id, std::string msg) {
                if (id == serial && !msg.empty() && msg.front() == '{')
                    send(0, msg.data(), msg.size(), MSG_NOSIGNAL);
            });
        if (symbol<func_start>(lib, "bambu_network_start")(agent) ||
            symbol<func_connect_printer>(lib, "bambu_network_connect_printer")(agent, serial, config.at("ip"),
                                                                              "bblp", config.at("access_code"), true))
            return 1;
        std::string packet(65536, '\0');
        for (;;) {
            auto count = recv(0, packet.data(), packet.size(), 0);
            if (count <= 0)
                break;
            auto publish = symbol<func_send_message_to_printer>(lib, "bambu_network_send_message_to_printer");
            const char status = publish(agent, serial, packet.substr(0, count), 0, 0) == 0 ? 'S' : 'F';
            send(0, &status, 1, MSG_NOSIGNAL);
        }
        symbol<func_disconnect_printer>(lib, "bambu_network_disconnect_printer")(agent);
        symbol<func_destroy_agent>(lib, "bambu_network_destroy_agent")(agent);
        return 0;
    } catch (...) {
        return 1;
    }
}

bool monitor_plugin(const fs::path& file, BambuService& service, const std::atomic<bool>& stop, Control& control)
{
    int fd[2];
    if (socketpair(AF_UNIX, SOCK_SEQPACKET | SOCK_CLOEXEC, 0, fd))
        return true;
    const auto child = fork();
    if (child == 0) {
        if (dup2(fd[1], 0) < 0)
            _exit(1);
        int null = open("/dev/null", O_WRONLY);
        if (null < 0 || dup2(null, 1) < 0 || dup2(null, 2) < 0)
            _exit(1);
#if defined(__GLIBC__) && defined(__GLIBC_PREREQ)
#if __GLIBC_PREREQ(2, 34)
        close_range(3, ~0U, 0);
#endif
#endif
        execl("/proc/self/exe", "orca-server", "--plugin-worker", file.c_str(), static_cast<char*>(nullptr));
        _exit(1);
    }
    close(fd[1]);
    if (child < 0) {
        close(fd[0]);
        return true;
    }
    struct Worker {
        int socket;
        pid_t pid;
        ~Worker() {
            close(socket);
            // Allow normal disconnect and teardown, but bound a stalled vendor callback.
            for (int i = 0; i < 10; ++i) {
                if (waitpid(pid, nullptr, WNOHANG) == pid)
                    return;
                usleep(20000);
            }
            kill(pid, SIGKILL);
            while (waitpid(pid, nullptr, 0) < 0 && errno == EINTR) {}
        }
    } worker{fd[0], child};
    using namespace std::chrono;
    auto deadline = steady_clock::now() + seconds(90);
    std::string buf(1024 * 1024, '\0');
    std::shared_ptr<Control::Request> pending;
    while (!stop && steady_clock::now() < deadline) {
        if (!pending && (pending = control.take())) {
            auto& data = pending->payload;
            if (send(fd[0], data.data(), data.size(), MSG_NOSIGNAL | MSG_DONTWAIT) != static_cast<ssize_t>(data.size()))
                break;
        }
        pollfd event{fd[0], POLLIN, 0};
        if (poll(&event, 1, 200) == 0)
            continue;
        auto n = recv(fd[0], buf.data(), buf.size(), MSG_DONTWAIT);
        if (n <= 0 || buf[0] == 'L')
            break;
        if (pending && (buf[0] == 'S' || buf[0] == 'F')) {
            pending->sent.set_value(buf[0] == 'S');
            pending.reset();
            continue;
        }
        if (buf[0] == 'R') {
            service.connection("refused");
            return false;
        }
        if (buf[0] == 'W') {
            service.connection("waiting");
            continue;
        }
        auto report = json::parse(buf.begin(), buf.begin() + n, nullptr, false);
        if (report.is_object() && service.receive_report(report))
            deadline = steady_clock::now() + seconds(90);
    }
    return true;
}
#else
bool plugin_installed(const std::filesystem::path&) { return false; }
void install_plugin(const std::filesystem::path&) { throw std::runtime_error("Unsupported platform."); }
int plugin_worker(const std::filesystem::path&) { return 1; }
bool monitor_plugin(const std::filesystem::path&, BambuService&, const std::atomic<bool>&, Control&) { return false; }
#endif

}} // namespace Slic3r::Web
