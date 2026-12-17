#include "Moonraker.hpp"
#include "slic3r/Utils/Bonjour.hpp"
#include <algorithm>
#include "Centauri.hpp"
#include "PrinterRegistry.hpp"
#include "PrintLibrary.hpp"
#include "BambuService.hpp"
#include "LanMonitor.hpp"
#include "Camera.hpp"
#include "PluginHost.hpp"
#include "http/HttpServer.hpp"

#include <array>
#include <functional>
#include <set>
#include <boost/algorithm/string/case_conv.hpp>
#include <boost/asio/ip/address_v4.hpp>
#include <boost/asio/ip/udp.hpp>
#include <boost/asio/steady_timer.hpp>
#include <boost/filesystem/operations.hpp>
#include <boost/asio/ip/tcp.hpp>
#include <boost/asio/io_context.hpp>
#include <boost/asio/ssl.hpp>
#include <chrono>
#include <openssl/ssl.h>
#include <openssl/x509.h>
#include <iostream>
#include <memory>
#include <utility>
#include <fstream>
#include <stdexcept>
#include <system_error>

namespace Slic3r { namespace Web {

namespace fs = std::filesystem;
using nlohmann::json;

PrinterRegistry::PrinterRegistry(BambuService& service, const fs::path& data, const fs::path& resources, bool enabled)
    : m_service(service), m_root(fs::absolute(data) / "lan-printers"), m_ca(fs::absolute(resources) / "cert" / "printer.cer"), m_enabled(enabled)
{
    if (!enabled)
        return;
    fs::create_directories(m_root);
#ifndef _WIN32
    fs::permissions(m_root, fs::perms::owner_all);
#endif
    for (const auto& dir : fs::directory_iterator(m_root)) {
        const auto file = dir.path() / "printer.json";
        if (dir.is_symlink() || !dir.is_directory() || !fs::is_regular_file(file))
            continue;
        try {
            start(dir.path().filename().string(), json::parse(std::ifstream(file)));
        } catch (const std::exception&) {
            // A damaged record must not prevent other printers or the slicer from starting.
            std::cerr << "orca-server: skipped invalid printer record in " << dir.path().filename() << std::endl;
        }
    }
}

PrinterRegistry::~PrinterRegistry() = default;

void PrinterRegistry::start(const std::string& id, const json& config)
{
    const auto transport = config.at("transport").get<std::string>();
    auto printer = m_service.add_printer(id, transport);
    try {
        auto file = m_root / id / "printer.json";
        m_entries.emplace(id, Entry{config.at("serial").get<std::string>(), std::make_unique<LanMonitor>(file, *printer, transport), printer, nullptr});
        if (m_controls) {
            printer->enable_controls(camera_available());
            printer->observe([library=m_library,id](const json& state){ library->observe(id,state); });
        }
    } catch (...) {
        m_service.remove_printer(id);
        throw;
    }
}

static bool private_address(const std::string& ip)
{
    boost::system::error_code ec;
    auto b = boost::asio::ip::make_address_v4(ip, ec).to_bytes();
    return !ec && ip.find('\0') == std::string::npos &&
        (b[0] == 10 || (b[0] == 172 && b[1] >= 16 && b[1] <= 31) || (b[0] == 192 && b[1] == 168));
}

// The device certificate carries the serial and, on newer printers, the
// model in the issuing CA name. No access code is sent during identification.
static void identify(json& config, const fs::path& ca)
{
    namespace asio = boost::asio;
    asio::io_context io;
    asio::ssl::context tls(asio::ssl::context::tls_client);
    tls.load_verify_file(ca.u8string());
    tls.set_verify_mode(asio::ssl::verify_peer);
    asio::ssl::stream<asio::ip::tcp::socket> socket(io, tls);
    bool verified = false;
    socket.lowest_layer().async_connect({asio::ip::make_address_v4(config.at("ip").get<std::string>()), 8883},
        [&](auto ec) {
            if (!ec)
                socket.async_handshake(asio::ssl::stream_base::client, [&](auto error) { verified = !error; });
        });
    io.run_for(std::chrono::seconds(5));
    if (!verified)
        throw std::runtime_error("Cannot verify printer.");
    auto common_name = [](X509_NAME* name) {
        char text[128]{};
        int size = X509_NAME_get_text_by_NID(name, NID_commonName, text, sizeof(text));
        return size > 0 && size < static_cast<int>(sizeof(text)) ? std::string(text, size) : std::string();
    };
    std::unique_ptr<X509, decltype(&X509_free)> cert(SSL_get_peer_certificate(socket.native_handle()), X509_free);
    if (!cert)
        throw std::runtime_error("Missing certificate.");
    config["serial"] = common_name(X509_get_subject_name(cert.get()));
    const auto issuer = common_name(X509_get_issuer_name(cert.get()));
    const std::string prefix = "BBL Device CA ";
    if (issuer.rfind(prefix, 0) == 0) {
        auto model         = issuer.substr(prefix.size());
        config["model_id"] = model.substr(0, model.find("-V"));
    }
}

// Only use the sender address. Advertised URLs and identities are untrusted.
// Adding the printer still runs the usual TLS certificate identification.
static json discover()
{
    namespace asio = boost::asio;
    using udp      = asio::ip::udp;
    asio::io_context io;
    udp::socket socket(io, udp::endpoint(udp::v4(), 0));
    asio::steady_timer timer(io, std::chrono::seconds(3));
    std::set<std::string> found;
    std::array<char, 4096> buffer{};
    udp::endpoint sender;
    std::function<void()> receive = [&] {
        socket.async_receive_from(asio::buffer(buffer), sender, [&](auto ec, size_t size) {
            if (ec)
                return;
            std::string message(buffer.data(), size);
            boost::algorithm::to_lower(message);
            auto ip = sender.address().to_string();
            if (private_address(ip) && message.find("urn:bambulab-com:device:3dprinter:1") != std::string::npos)
                found.insert(ip);
            if (found.size() < 64)
                receive();
        });
    };
    timer.async_wait([&](auto) { socket.close(); });
    receive();
    for (unsigned short port : {2021, 1990}) {
        const std::string packet = "M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:" + std::to_string(port) +
                                   "\r\nMAN: \"ssdp:discover\"\r\nMX: 2\r\nST: urn:bambulab-com:device:3dprinter:1\r\n\r\n";
        socket.send_to(asio::buffer(packet), {asio::ip::make_address_v4("239.255.255.250"), port});
    }
    io.run();
    return json(found);
}

void PrinterRegistry::add_routes(HttpServer& server)
{
    server.route("GET", "/api/v1/bambu/setup", [this](const HttpRequest&) {
        return HttpResponse::json(200, json{{"enabled", m_enabled},
                                            {"plugin", plugin_supported},
                                            {"installed", m_enabled && plugin_installed(m_root.parent_path())}}
                                           .dump());
    });
    if (!m_enabled)
        return;

    server.route("POST", "/api/v1/printers/discover", [](const HttpRequest& req) {
        if (req.content_type != "application/json" || req.body != "{}")
            return HttpResponse::error(400, "invalid", "Expected an empty object.");
        // Scope the desktop DNS-SD socket to one bounded search. Only surface
        // candidates here. The normal connection check still runs on Connect.
        try {
            auto io = std::make_shared<boost::asio::io_context>();
            json found = json::array();
            std::set<std::string> seen;
            LookupSocket socket({}, "moonraker", "_moonraker._tcp.local", "tcp", [&](BonjourReply&& reply) {
                const auto ip = reply.ip.to_string();
                if (found.size() < 64 && private_address(ip) && reply.port &&
                    seen.insert(ip + ":" + std::to_string(reply.port)).second)
                    found.push_back({{"ip", ip}, {"port", reply.port}, {"name", reply.service_name}});
            }, BonjourRequest::MCAST_IP4, io);
            socket.send();
            io->run_for(std::chrono::seconds(3));
            return HttpResponse::json(200, found.dump(-1, ' ', false, json::error_handler_t::replace));
        } catch (const std::exception&) {
            return HttpResponse::error(503, "discovery", "Bonjour discovery unavailable. Enter the printer IP address.");
        }
    });
    server.route("POST", "/api/v1/bambu/discover", [](const HttpRequest& req) {
        if (req.content_type!="application/json" || req.body!="{}")
            return HttpResponse::error(400,"invalid","Expected an empty object.");
        try { return HttpResponse::json(200,discover().dump()); }
        catch (...) { return HttpResponse::error(503,"discovery","LAN discovery unavailable. Enter the printer IP address."); }
    });
    server.route("POST", "/api/v1/bambu/install", [this](const HttpRequest& req) {
        const auto body = req.body.size() <= 128 ? json::parse(req.body, nullptr, false) : json();
        const bool update = body == json{{"consent", true}, {"update", true}};
        if (!plugin_supported || req.content_type != "application/json" ||
            (!update && body != json{{"consent", true}}))
            return HttpResponse::error(400, "consent_required", "Confirm plugin installation first.");
        std::lock_guard<std::mutex> lock(m_mutex);
        try {
            if (update || !plugin_installed(m_root.parent_path()))
                install_plugin(m_root.parent_path());
            return HttpResponse::json(200, "true");
        } catch (const std::exception&) {
            return HttpResponse::error(502, "install_failed", "Unable to install the Bambu network plugin.");
        }
    });
    server.route("GET", "/api/v1/printers/physical", [this](const HttpRequest&) {
        auto list = json::array();
        try {
            const auto presets = physical_presets();
            for (const auto& item : presets)
                if (private_address(item.at("ip")))
                    list.push_back({{"name", item.at("name")}, {"ip", item.at("ip")},
                                    {"port", item.at("port")}, {"https", item.at("https")}});
        } catch (const std::exception&) {
            return HttpResponse::error(422, "preset", "Check physical printer presets.");
        }
        return HttpResponse::json(200, list.dump());
    });
    server.route("POST", "/api/v1/bambu/printers", [this](const HttpRequest& req) {
        const auto invalid = HttpResponse::error(400, "invalid_printer", "Check the printer details.");
        if (req.content_type != "application/json" || req.body.size() > 2048)
            return invalid;
        auto config = json::parse(req.body, nullptr, false);
        std::string replace;
        if (config.is_object() && config.contains("replace")) {
            if (!config["replace"].is_string() || config["replace"] == "")
                return invalid;
            replace = config["replace"].get<std::string>();
            config.erase("replace");
        }
        if (config.is_object() && config.size() == 1 && config.contains("physical") && config["physical"].is_string()) {
            try {
                config = physical_presets().at(config["physical"].get<std::string>());
            } catch (const std::exception&) {
                return invalid;
            }
        } else if (!config.is_object() || (config.size() != 6 &&
            !(config.size() == 7 && config.contains("port") && config.value("transport", json()) == "moonraker")))
            return invalid;
        for (auto key : {"name", "ip", "model_id", "serial", "access_code", "transport"})
            if (!config.contains(key) || !config[key].is_string())
                return invalid;
        const bool centauri = config["transport"] == "centauri";
        const auto token = config["access_code"].get<std::string>();
        const bool moon = config["transport"] == "moonraker";
        if (!replace.empty() && !moon)
            return invalid;
        if (!private_address(config["ip"]) || (!moon && (token.empty() || token.size() > 64 || (!centauri && token.size() != 8))))
            return invalid;
        if (moon) {
            auto port = config.value("port", json(7125));
            if (!port.is_number_integer() || port < 1 || port > 65535 || token.size() > 128 ||
                token.find_first_not_of("0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_-") != std::string::npos)
                return invalid;
            auto ip = config["ip"].get<std::string>();
            try {
                moonraker_identify(ip, port.get<int>(), token, config.value("https", false), config.value("moon_ca", ""));
            } catch (const std::exception&) {
                return HttpResponse::error(422, "connection_failed", "Check the Moonraker address, port and API key.");
            }
            config["port"] = port;
            config["model_id"] = "moonraker";
            std::replace(ip.begin(), ip.end(), '.', 'X');
            config["serial"] = "KL" + ip + "P" + port.dump();
        } else if (centauri) {
            if (token.find_first_not_of("0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_-") != std::string::npos)
                return invalid;
            config["model_id"] = centauri_model;
            try {
                config["serial"] = centauri_identify(config["ip"], token);
            } catch (const std::exception&) {
                return HttpResponse::error(422, "connection_failed", "Check the Centauri LAN address and access code.");
            }
            if (config["name"] == "")
                config["name"] = "Centauri Carbon 2 · " + config["ip"].get<std::string>();
        } else if (config["serial"] == "" && config["model_id"] == "") {
            const auto failed = HttpResponse::error(422, "identify_failed", "Unable to identify printer.");
            try {
                identify(config, m_ca);
            } catch (const std::exception&) {
                return failed;
            }
            if (!m_service.known_model(config["model_id"]))
                return failed;
        }
        if (config["name"] == "")
            config["name"] = config["model_id"].get<std::string>() + " · " + config["ip"].get<std::string>();
        const auto serial = config["serial"].get<std::string>();
        const auto name = config["name"].get<std::string>();
        const auto code = config["access_code"].get<std::string>();
        if (serial.empty() || serial.size() > 63 || serial.find_first_not_of("0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz") != std::string::npos ||
            name.empty() || name.size() > 80 || code.find_first_of("\r\n\0", 0, 3) != std::string::npos ||
            (!moon && !centauri && !m_service.known_model(config["model_id"])) ||
            (!moon && !centauri && config["transport"] != "direct" && config["transport"] != "plugin"))
            return invalid;
        std::lock_guard<std::mutex> lock(m_mutex);
        if (config["transport"] == "plugin" && !plugin_installed(m_root.parent_path()))
            return HttpResponse::error(409, "plugin_required", "Install the Bambu network plugin first.");
        // Never retarget queued work to a different Moonraker endpoint.
        auto existing = m_entries.find(replace);
        if (!replace.empty() && (existing == m_entries.end() || existing->second.serial != serial))
            return invalid;
        for (const auto& [id, entry] : m_entries)
            if (entry.serial == serial && id != replace)
                return HttpResponse::error(409, "duplicate_printer", "This printer is already saved.");
        if (replace.empty() && m_entries.size() >= 32)
            return HttpResponse::error(409, "printer_limit", "Printer limit reached.");
        auto id = replace.empty() ? boost::filesystem::unique_path("printer-%%%%%%%%%%%%%%%%").string() : replace;
        auto dir = m_root / id;
        std::error_code ec;
        if (replace.empty() && !fs::create_directory(dir, ec))
            return HttpResponse::error(500, "save_failed", "Cannot create printer folder.");
        const auto temp = dir / "printer.tmp";
        try {
            if (!replace.empty()) {
                auto old = json::parse(std::ifstream(dir / "printer.json"));
                if (old.at("transport") != "moonraker" || old.value("https", false) != config.value("https", false))
                    return invalid;
            }
            std::ofstream out(temp);
            out.exceptions(std::ios::failbit | std::ios::badbit);
#ifndef _WIN32
            fs::permissions(temp, fs::perms::owner_read | fs::perms::owner_write);
#endif
            config["ca_file"] = m_ca.u8string();
            out << config.dump();
            out.close();
            if (replace.empty()) {
                fs::rename(temp, dir / "printer.json");
                start(id, config);
            } else {
                // Moonraker reads credentials once at construction. Keep the old
                // monitor and file until the new configuration is usable.
                auto& entry = existing->second;
                auto monitor = std::make_unique<LanMonitor>(temp, *entry.printer, "moonraker");
                fs::rename(temp, dir / "printer.json");
                entry.monitor = std::move(monitor);
            }
            return HttpResponse::json(201, json{{"id", id}}.dump());
        } catch (const std::exception&) {
            if (replace.empty())
                fs::remove_all(dir, ec);
            else
                fs::remove(temp, ec);
            return HttpResponse::error(500, "save_failed", "Cannot save printer.");
        }
    });
    server.route("DELETE", "/api/v1/bambu/printers/{id}", [this](const HttpRequest& req) {
        std::lock_guard<std::mutex> lock(m_mutex);
        const auto& id = req.params.at("id");
        if (!m_entries.count(id))
            return HttpResponse::error(404, "unknown_printer", "Unknown printer.");
        m_entries.erase(id);
        m_service.remove_printer(id);
        std::error_code ec;
        fs::remove_all(m_root / id, ec);
        if (ec)
            return HttpResponse::error(500, "remove_failed", "Cannot remove printer files.");
        return HttpResponse::json(200, "true");
    });
}

}} // namespace Slic3r::Web
