#include "services/WebPush.hpp"
// orca-server: the headless back end of the OrcaSlicer web UI (see webui/ROADMAP.md). It links
// libslic3r without the GUI and serves the web client and its API over HTTP.

// libslic3r's SVG and emboss code references the header-only nanosvg implementation, which each
// executable provides once, before any libslic3r header can include nanosvg.h without it.
#define NANOSVG_IMPLEMENTATION
#include "nanosvg/nanosvg.h"
#define NANOSVGRAST_IMPLEMENTATION
#include "nanosvg/nanosvgrast.h"

#include "bambu/BambuService.hpp"
#include "bambu/Storage.hpp"
#include "bambu/LanMonitor.hpp"
#include "bambu/PrinterRegistry.hpp"
#include "bambu/PluginHost.hpp"
#include "events/EventBus.hpp"
#include "events/JobRegistry.hpp"
#include "http/HttpServer.hpp"
#include "presets/PresetService.hpp"
#include "project/BlobStore.hpp"
#include "project/ProjectService.hpp"
#include "slicing/SliceService.hpp"
#include "services/ElegooCloud.hpp"
#include "services/HealthService.hpp"
#include "services/Pages.hpp"
#include "services/ModelLinks.hpp"
#include "services/SchemaService.hpp"

#include "libslic3r/Utils.hpp"
#include "libslic3r_version.h"

#include <boost/asio/io_context.hpp>
#include <boost/asio/signal_set.hpp>
#include <boost/asio/steady_timer.hpp>
#include <boost/dll/runtime_symbol_info.hpp>
#include <boost/log/trivial.hpp>
#include <boost/program_options/options_description.hpp>
#include <boost/program_options/parsers.hpp>
#include <boost/program_options/value_semantic.hpp>
#include <boost/program_options/variables_map.hpp>
#include <boost/system/error_code.hpp>

#include <csignal>
#include <cstdint>
#include <cstdlib>
#include <exception>
#include <filesystem>
#include <iostream>
#include <string>
#include <system_error>

namespace fs = std::filesystem;
namespace po = boost::program_options;
using namespace Slic3r;

namespace {

constexpr const char* DATA_DIR_NAME = "OrcaSlicer-web";

fs::path server_data_dir()
{
#ifdef _WIN32
    if (const char* appdata = std::getenv("APPDATA"); appdata != nullptr && *appdata != '\0')
        return fs::u8path(appdata) / DATA_DIR_NAME;
    return fs::current_path() / DATA_DIR_NAME;
#else
    return fs::u8path(xdg_config_dir(DATA_DIR_NAME));
#endif
}

// The resources directory of an installed server sits beside the binary's directory, as the
// desktop app's does; a binary in the build tree uses the source tree's.
fs::path default_resources_dir(const fs::path& exe_dir)
{
    for (const fs::path& candidate : {exe_dir.parent_path() / "resources", exe_dir / "resources"}) {
        std::error_code ec;
        if (fs::is_directory(candidate, ec))
            return candidate;
    }
    return fs::u8path(ORCA_SOURCE_RESOURCES_DIR);
}

// "host:port", "[v6]:port" or a bare port.
bool parse_listen(const std::string& text, std::string& host, uint16_t& port)
{
    std::string port_text = text;
    if (const size_t colon = text.rfind(':'); colon != std::string::npos) {
        host      = text.substr(0, colon);
        port_text = text.substr(colon + 1);
        if (host.size() >= 2 && host.front() == '[' && host.back() == ']')
            host = host.substr(1, host.size() - 2);
    }
    try {
        size_t    used  = 0;
        const int value = std::stoi(port_text, &used);
        if (used != port_text.size() || value < 0 || value > 65535 || host.empty())
            return false;
        port = uint16_t(value);
        return true;
    } catch (const std::exception&) {
        return false;
    }
}

} // namespace

int main(int argc, char** argv)
{
    if (argc == 3 && std::string(argv[1]) == "--plugin-worker")
        return Web::plugin_worker(fs::u8path(argv[2]));
    const fs::path exe_dir = fs::path(boost::dll::program_location().parent_path().native());

    po::options_description options("orca-server options");
    // clang-format off
    options.add_options()
        ("help,h", "Print this help and exit.")
        ("version", "Print the version and exit.")
        ("listen", po::value<std::string>()->default_value("127.0.0.1:8080"),
            "Address and port to listen on. Use 0.0.0.0:8080 to accept other machines; "
            "complete password setup on a trusted network.")
        ("datadir", po::value<std::string>(), "User data directory: presets, projects, settings. Default: the per-user config directory's OrcaSlicer-web.")
        ("extensions-socket", po::value<std::string>()->default_value(""), "Private Unix socket of the isolated extension manager.")
        ("pages-socket", po::value<std::string>()->default_value(""), "Private Unix socket of a trusted Python Pages worker.")
        ("allow-same-origin-framing", "Let a page on the same origin show the web UI in a frame (frame-ancestors 'self' and X-Frame-Options SAMEORIGIN instead of 'none' and DENY). Enable only if you trust every app on that origin.")
        ("bambu-controls", "Enable physical controls, camera and print submission for managed printers on a trusted network.")
        ("bambu-printers", "Allow trusted web clients to manage read-only Bambu LAN monitors and install the optional network plugin.")
        ("bambu-monitor", po::value<std::string>(), "Read-only LAN status from a private Bambu configuration file.")
        ("bambu-storage", po::value<std::string>(), "Private LAN printer storage configuration file for FTPS uploads.")
        ("bambu-replay", po::value<std::string>(), "Replay a local JSON fixture as a simulated Bambu printer.")
        ("print-queue", po::value<std::string>(), "Existing directory watched by a local print service. Disabled by default.")
        ("resources", po::value<std::string>(), "OrcaSlicer resources directory (profiles, printers, images).")
        ("www", po::value<std::string>(), "Directory of the built web client to serve. Default: www beside the binary.")
        ("http-threads", po::value<int>()->default_value(2), "Threads for HTTP I/O.")
        ("loglevel", po::value<unsigned>()->default_value(3), "0 fatal, 1 error, 2 warning, 3 info, 4 debug, 5 trace.");
    // clang-format on

    po::variables_map args;
    try {
        po::store(po::parse_command_line(argc, argv, options), args);
        po::notify(args);
    } catch (const std::exception& ex) {
        std::cerr << "orca-server: " << ex.what() << "\n\n" << options << std::endl;
        return EXIT_FAILURE;
    }
    if (args.count("help")) {
        std::cout << "Usage: orca-server [options]\n\n" << options << std::endl;
        return EXIT_SUCCESS;
    }
    if (args.count("version")) {
        std::cout << SLIC3R_APP_NAME << " server " << SoftFever_VERSION << std::endl;
        return EXIT_SUCCESS;
    }

    set_logging_level(args["loglevel"].as<unsigned>());

    Web::HttpServer::Options http;
    if (!parse_listen(args["listen"].as<std::string>(), http.address, http.port)) {
        std::cerr << "orca-server: --listen wants host:port, got '" << args["listen"].as<std::string>() << "'" << std::endl;
        return EXIT_FAILURE;
    }
    http.threads  = args["http-threads"].as<int>();
    http.allow_same_origin_framing = args.count("allow-same-origin-framing") > 0;
    http.max_body = std::size_t(512) << 20; // a model or project upload
    http.on_error = [](const std::string& message) { BOOST_LOG_TRIVIAL(warning) << "http: " << message; };

    const fs::path resources = args.count("resources") ? fs::u8path(args["resources"].as<std::string>()) : default_resources_dir(exe_dir);
    const fs::path data      = args.count("datadir") ? fs::u8path(args["datadir"].as<std::string>()) : server_data_dir();
    const fs::path www       = args.count("www") ? fs::u8path(args["www"].as<std::string>()) : exe_dir / "www";

    std::error_code ec;
    if (!fs::is_directory(resources, ec)) {
        std::cerr << "orca-server: resources directory not found: " << resources.u8string() << std::endl;
        return EXIT_FAILURE;
    }
    fs::create_directories(data, ec);
    if (!fs::is_directory(data, ec)) {
        std::cerr << "orca-server: cannot create data directory " << data.u8string() << std::endl;
        return EXIT_FAILURE;
    }
    if (fs::is_directory(www, ec))
        http.static_root = www;
    else
        BOOST_LOG_TRIVIAL(warning) << "no web client at " << www.u8string() << "; serving the API only";

    // The same directory layout the desktop app sets up in CLI::setup().
    set_resources_dir(resources.u8string());
    set_var_dir((resources / "images").u8string());
    set_local_dir((resources / "i18n").u8string());
    set_sys_shapes_dir((resources / "shapes").u8string());
    set_custom_gcodes_dir((resources / "custom_gcodes").u8string());
    set_data_dir(data.u8string());
    const fs::path temp = fs::temp_directory_path(ec) / "orca-server";
    fs::create_directories(temp, ec);
    set_temporary_dir(temp.u8string());

    // Before the server, so that they outlive its connections.
    Web::EventBus    events;
    Web::JobRegistry jobs(events);

    Web::PresetService presets(&events);
    {
        std::string error;
        if (!presets.load(error)) {
            std::cerr << "orca-server: " << error << std::endl;
            return EXIT_FAILURE;
        }
    }

    Web::BlobStore      blobs;
    Web::ProjectService projects(presets, blobs, &events);
    projects.enable_storage((data / "projects").u8string());
    std::string print_queue;
    if (args.count("print-queue")) {
        const auto path = fs::canonical(fs::u8path(args["print-queue"].as<std::string>()), ec);
        if (ec || !fs::is_directory(path, ec) || path.filename().empty()) {
            std::cerr << "orca-server: --print-queue requires an existing queue directory." << std::endl;
            return EXIT_FAILURE;
        }
        print_queue = path.u8string();
    }
    Web::BambuService bambu(events, resources);
    Web::PrinterRegistry printers(bambu, data, resources, args.count("bambu-printers") || args.count("bambu-controls"));
    Web::SliceService slicing(projects, presets, jobs, print_queue);
    if (auto socket = args["extensions-socket"].as<std::string>(); !socket.empty())
        slicing.set_layer_hooks([socket](const nlohmann::json& job) { return Web::run_layer_hooks(socket, job); });

    if (args.count("bambu-storage")) {
        try {
            auto storage = std::make_shared<Web::BambuStorage>(fs::u8path(args["bambu-storage"].as<std::string>()));
            if (!Web::bambu_models(resources).contains(storage->model()))
                throw std::invalid_argument("Unknown model.");
            slicing.set_storage(std::move(storage));
        } catch (const std::exception&) {
            std::cerr << "orca-server: invalid --bambu-storage file. Check permissions, model and FTPS settings." << std::endl;
            return EXIT_FAILURE;
        }
    }
    if (args.count("bambu-replay")) {
        try {
            bambu.load_replay(fs::u8path(args["bambu-replay"].as<std::string>()));
        } catch (const std::exception& e) {
            std::cerr << "orca-server: invalid Bambu replay file: " << e.what() << std::endl;
            return EXIT_FAILURE;
        }
    }
    std::unique_ptr<Web::LanMonitor> monitor;
    if (args.count("bambu-monitor")) {
        try {
            monitor = std::make_unique<Web::LanMonitor>(fs::u8path(args["bambu-monitor"].as<std::string>()), bambu);
        } catch (const std::exception&) {
            std::cerr << "orca-server: invalid --bambu-monitor configuration. Check the file, model and permissions, and disable replay." << std::endl;
            return EXIT_FAILURE;
        }
    }
    http.auth_file = data / "web-password";
    Web::WebPush push(data);
    Web::HttpServer server(http);
    push.add_routes(server);
    printers.add_routes(server);
    Web::register_pages(server, args["pages-socket"].as<std::string>(), args["extensions-socket"].as<std::string>());
    Web::register_model_links(server);
    if (args.count("bambu-printers") || args.count("bambu-controls"))
        Web::register_elegoo_cloud(server, jobs, data, {}, args.count("bambu-controls") ? Web::elegoo_live(slicing, presets) : Web::ElegooLive{});
    if (args.count("bambu-controls"))
        printers.add_control_routes(server, slicing, presets, jobs);
    bambu.add_routes(server);
    server.route("POST", "/api/v1/projects/{id}/bambu/check", [&](const Web::HttpRequest& req) {
        try {
            const auto body = nlohmann::json::parse(req.body);
            const auto& reviewed = body.at("plan");
            const auto plan = slicing.print_plan(req.params.at("id"), reviewed.at("plate"));
            if (plan != reviewed)
                return Web::HttpResponse::error(409, "slice_changed", "The plate selection or slices changed. Review the print again.");
            return Web::HttpResponse::json(200, bambu.check_mapping(plan, body).dump());
        } catch (const nlohmann::json::exception&) {
            return Web::HttpResponse::error(400, "bad_request", "Expected a reviewed plan, device, slots and mapping.");
        } catch (const std::invalid_argument& e) {
            return Web::HttpResponse::error(409, "mapping_refused", e.what());
        }
    });
    server.route("GET", "/api/v1/bambu/plugin", [plugins = data / "plugins"](const Web::HttpRequest&) {
        return Web::HttpResponse::json(200, Web::bambu_plugin_inventory(plugins).dump());
    });
    server.websocket("/api/v1/events", events.websocket_handler());
    jobs.add_routes(server);
    presets.add_routes(server);
    blobs.add_routes(server);
    projects.add_routes(server);
    slicing.add_routes(server);
    Web::register_health_service(server);
    Web::register_schema_service(server);

    std::string error;
    if (!server.start(error)) {
        std::cerr << "orca-server: " << error << std::endl;
        return EXIT_FAILURE;
    }
    BOOST_LOG_TRIVIAL(info) << "resources: " << resources.u8string() << ", data: " << data.u8string();
    std::cout << "orca-server " << SoftFever_VERSION << " listening on http://"
              << (http.address.find(':') != std::string::npos ? "[" + http.address + "]" : http.address) << ":" << server.port()
              << std::endl;

    boost::asio::io_context signals_ioc;
    boost::asio::signal_set signals(signals_ioc, SIGINT, SIGTERM);
    boost::asio::steady_timer replay(signals_ioc);
    std::function<void()> tick = [&] {
        if (args.count("bambu-replay")) {
            bambu.advance();
            replay.expires_after(std::chrono::seconds(2));
            replay.async_wait([&](const boost::system::error_code& error) {
                if (!error)
                    tick();
            });
        }
    };
    tick();
    signals.async_wait([&](const boost::system::error_code&, int) { signals_ioc.stop(); });
    signals_ioc.run();

    std::cout << "orca-server: shutting down" << std::endl;
    server.stop();
    return EXIT_SUCCESS;
}
