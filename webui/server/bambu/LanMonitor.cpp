#include "Centauri.hpp"
#include "LanMonitor.hpp"
#include "BambuService.hpp"
#include "PluginHost.hpp"

#include <async_mqtt/asio_bind/predefined_layer/mqtts.hpp>
#include <async_mqtt/asio_bind/client.hpp>
#include <boost/asio/ssl/host_name_verification.hpp>
#include <boost/filesystem/operations.hpp>

namespace Slic3r { namespace Web {

namespace mqtt = async_mqtt;
namespace asio = boost::asio;
using namespace std::chrono_literals;

LanMonitor::LanMonitor(const std::filesystem::path& file, BambuService& service, const std::string& transport)
    : BambuLanConfig(file), m_service(service), m_file(file), m_plugin(transport == "plugin")
{
    m_service.configure_lan(m_model, m_name, m_serial.substr(0, 3));
    m_worker = std::thread([this] { run(); });
}

LanMonitor::~LanMonitor()
{
    m_stop = true;
    m_worker.join();
}

void LanMonitor::run()
{
    while (!m_stop) {
        try {
            if (!(m_model == "moonraker" ? moonraker_session() : m_model == centauri_model ? centauri_session() : m_plugin ? monitor_plugin(m_file, m_service, m_stop, control) : session()))
                return; // A rejected login or subscription needs operator intervention.
        } catch (const std::exception&) {
            // Never forward TLS paths, credentials or raw broker diagnostics to the event bus.
        }
        control.disconnect();
        if (m_stop)
            break;
        m_service.connection("offline");
        for (int i = 0; i < 50 && !m_stop; ++i)
            std::this_thread::sleep_for(100ms);
    }
}

bool LanMonitor::session()
{
    asio::io_context io;
    asio::ssl::context tls(asio::ssl::context::tls_client);
    tls.load_verify_file(m_ca);
    tls.set_verify_mode(asio::ssl::verify_peer);
    using Client = mqtt::client<mqtt::protocol_version::v3_1_1, mqtt::protocol::mqtts>;
    Client client(io.get_executor(), tls);
    client.next_layer().set_verify_callback(asio::ssl::host_name_verification(m_serial));
    client.set_pingresp_recv_timeout(10s);
    const auto topic = "device/" + m_serial + "/report";
    const auto port = std::to_string(m_mqtt_port);
    bool retry = true;
    asio::steady_timer deadline(io);
    auto timeout = [&](std::chrono::seconds duration) {
        deadline.expires_after(duration);
        deadline.async_wait([&](auto ec) { if (!ec) io.stop(); });
    };
    auto refused = [&] {
        retry = false;
        m_service.connection("refused");
        io.stop();
    };
    std::function<void()> receive;
    receive = [&] {
        client.async_recv([&](auto ec, auto packet) {
            if (ec || !packet)
                return io.stop();
            const auto* report = packet->template get_if<mqtt::v3_1_1::publish_packet>();
            if (report && report->topic() == topic && report->size() <= 1024 * 1024) {
                const auto data = nlohmann::json::parse(report->payload(), nullptr, false);
                if (data.is_object() && m_service.receive_report(data))
                    timeout(90s);
            }
            receive();
        });
    };
    timeout(15s);
    client.async_underlying_handshake(m_address, port, [&](auto ec) {
        if (ec)
            return io.stop();
        client.async_start(true, uint16_t(30), "OrcaWeb" + boost::filesystem::unique_path("%%%%%%%%%%%%").string(),
                           std::string("bblp"), m_code, [&](auto error, auto ack) {
            if (ack && static_cast<int>(ack->code()) != 0)
                return refused();
            if (error || !ack)
                return io.stop();
            auto id = client.acquire_unique_packet_id();
            if (!id)
                return io.stop();
            std::vector<mqtt::topic_subopts> topics{{topic, mqtt::qos::at_most_once}};
            client.async_subscribe(*id, std::move(topics), [&](auto err, auto sub) {
                if (sub && (sub->entries().size() != 1 || sub->entries()[0] == mqtt::suback_return_code::failure))
                    return refused();
                if (err || !sub)
                    return io.stop();
                m_service.connection("waiting");
                timeout(90s);
                receive();
            });
        });
    });
    while (!m_stop && !io.stopped()) {
        io.run_for(100ms);
        if (!io.stopped()) {
            if (auto request = control.take())
                client.async_publish("device/" + m_serial + "/request", request->payload,
                                     mqtt::qos::at_most_once, [request](auto error, auto) {
                    request->sent.set_value(!error);
                });
        }
    }
    return retry;
}

}} // namespace Slic3r::Web
