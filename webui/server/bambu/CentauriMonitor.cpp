#include "LanMonitor.hpp"
#include "BambuService.hpp"

#include <async_mqtt/asio_bind/predefined_layer/mqtt.hpp>
#include <async_mqtt/asio_bind/client.hpp>
#include <boost/asio/io_context.hpp>
#include <boost/asio/steady_timer.hpp>
#include <chrono>
#include <cstdint>
#include <functional>
#include <memory>
#include <nlohmann/json.hpp>
#include <random>
#include <string>
#include <utility>
#include <vector>

namespace Slic3r { namespace Web {
namespace {
using nlohmann::json;

// Convert full method 1002 replies into the fields used by the shared monitor.
// Do not forward the printer's raw system_info (serial, address, etc.).
json status_report(const json& result)
{
    const auto& machine = result.at("machine_status");
    const int state = machine.at("status").get<int>();
    const int sub = machine.value("sub_status", 0);
    const auto status = state == 1 ? "IDLE" : state != 2 ? "PREPARE" :
                        sub == 2502 || sub == 2505 ? "PAUSE" : sub == 2077 ? "FINISH" : "RUNNING";
    json report = {{"command", "push_status"}, {"gcode_state", status}, {"mc_percent", machine.value("progress", 0)},
                   {"print_error", machine.value("exception_status", json::array()).empty() ? 0 : 1}};
    const auto task = result.value("print_status", json::object());
    report["layer_num"] = task.value("current_layer", 0);
    report["total_layer_num"] = task.value("total_layer", 0);
    report["mc_remaining_time"] = task.value("remaining_time_sec", 0) / 60;
    auto heater = [&](const char* key, std::string name) {
        if (result.contains(key)) {
            const auto& readings = result.at(key);
            report[name + "_temper"] = readings.at("temperature");
            report[name + "_target_temper"] = readings.at("target");
        }
    };
    heater("extruder", "nozzle");
    heater("heater_bed", "bed");
    heater("box", "chamber");
    if (result.contains("ztemperature_sensor") && !result.contains("box") && result.at("ztemperature_sensor").contains("temperature"))
        report["chamber_temper"] = result.at("ztemperature_sensor").at("temperature");
    if (result.contains("nozzle_diameter"))
        report["nozzle_diameter"] = result.at("nozzle_diameter");
    json telemetry = json::object();
    const auto fans = result.value("fans", json::object());
    for (const char* key : {"fan", "aux_fan", "box_fan"}) {
        if (!fans.contains(key)) continue;
        const double speed = fans.at(key).value("speed", -1.0);
        if (speed >= 0 && speed <= 1)
            telemetry[std::string(key) == "fan" ? "part_fan" : std::string(key) == "aux_fan" ? "aux_fan" : "exhaust_fan"] = int(speed * 100 + 0.5);
    }
    const auto led = result.value("led", json::object());
    if (led.contains("status")) telemetry["lamp"] = led.at("status") == 1 || led.at("status") == true;
    const auto mode = result.value("gcode_move", json::object()).value("speed_mode", -1);
    if (mode >= 0 && mode <= 3) telemetry["speed_mode"] = mode;
    report["subtask_name"] = task.value("filename", "");
    return {{"print", report}, {"telemetry", telemetry}};
}
}

// CC2 LAN protocol: https://github.com/bjan/pycentauri/blob/main/docs/PROTOCOL.md
// Use only our registration and response topics. Poll for complete status so a
// missed delta cannot leave a previous job marked idle.
bool LanMonitor::centauri_session()
{
    namespace mqtt = async_mqtt;
    namespace asio = boost::asio;
    using namespace std::chrono;
    asio::io_context io;
    mqtt::client<mqtt::protocol_version::v3_1_1, mqtt::protocol::mqtt> client(io.get_executor());
    const auto id = "1_PC_" + std::to_string(std::random_device{}() & 0x7fffffff);
    const auto root = "elegoo/" + m_serial + "/";
    const auto registration = root + id + "_req/register_response";
    const auto response = root + id + "/api_response";
    bool registered = false, retry = true;
    int sequence = 0, poll_id = -1, canvas_id = -1, command_id = -1;
    int pending_method = 0;
    auto deadline = steady_clock::now() + seconds(12);
    auto canvas_deadline = steady_clock::now() + seconds(10);
    auto ping = steady_clock::now() + seconds(25);
    auto poll = steady_clock::now();
    std::shared_ptr<Control::Request> pending;
    auto publish = [&](const std::string& topic, const json& body) {
        client.async_publish(topic, body.dump(), mqtt::qos::at_most_once,
                             [&](auto ec, auto) { if (ec) io.stop(); });
    };
    auto request = [&](int method, json params) {
        publish(root + id + "/api_request", {{"id", ++sequence}, {"method", method}, {"params", std::move(params)}});
        return sequence;
    };
    std::function<void()> receive;
    receive = [&] {
        client.async_recv([&](auto ec, auto packet) {
            if (ec || !packet)
                return io.stop();
            auto* msg = packet->template get_if<mqtt::v3_1_1::publish_packet>();
            if (msg && msg->size() <= 1024 * 1024) {
                const auto data = json::parse(msg->payload(), nullptr, false);
                if (msg->topic() == registration && data.value("error", "") == "ok")
                    registered = true;
                if (msg->topic() == response && data.contains("result") && data.contains("id")) {
                    const auto& result = data.at("result");
                    if (data.at("id") == poll_id && result.contains("machine_status") && result.value("error_code", 0) == 0) {
                        m_service.receive_report(status_report(result));
                        deadline = steady_clock::now() + seconds(12);
                    } else if (data.at("id") == canvas_id) {
                        try {
                            m_service.canvas(result.contains("canvas_info") ? result.at("canvas_info") : result);
                            canvas_deadline = steady_clock::now() + seconds(10);
                        } catch (const json::exception&) {
                            canvas_deadline = steady_clock::now();
                        }
                    } else if (pending && data.at("id") == command_id) {
                        const bool ok = result.value("error_code", -1) == 0;
                        if (ok && pending_method == 1002) {
                            m_service.receive_report(status_report(result));
                            deadline = steady_clock::now() + seconds(12);
                        } else if (ok && pending_method == 2005) {
                            m_service.canvas(result.contains("canvas_info") ? result.at("canvas_info") : result);
                            canvas_deadline = steady_clock::now() + seconds(10);
                        } else if (ok && (pending_method == 1044 || pending_method == 1036 || pending_method == 1047))
                            pending->response = result.dump();
                        pending->sent.set_value(ok);
                        pending.reset();
                    }
                }
            }
            receive();
        });
    };
    client.async_underlying_handshake(m_address, "1883", [&](auto ec) {
        if (ec) return io.stop();
        client.async_start(true, uint16_t(30), id, std::string("elegoo"), m_code, [&](auto err, auto ack) {
            if (ack && static_cast<int>(ack->code()) != 0) {
                m_service.connection("refused");
                retry = false;
                return io.stop();
            }
            auto packet = client.acquire_unique_packet_id();
            if (err || !ack || !packet) return io.stop();
            std::vector<mqtt::topic_subopts> topics{{registration, mqtt::qos::at_most_once}, {response, mqtt::qos::at_most_once}};
            client.async_subscribe(*packet, std::move(topics), [&](auto error, auto sub) {
                if (error || !sub) return io.stop();
                receive();
                publish(root + "api_register", {{"client_id", id}, {"request_id", id + "_req"}});
            });
        });
    });
    while (!m_stop && !io.stopped() && steady_clock::now() < deadline) {
        io.run_for(milliseconds(80));
        if (!registered || io.stopped())
            continue;
        const auto now = steady_clock::now();
        if (now >= canvas_deadline) {
            m_service.canvas({{"canvas_list", json::array()}});
            canvas_deadline = now + seconds(10);
        }
        if (now >= ping) {
            publish(root + id + "/api_request", {{"type", "PING"}});
            ping = now + seconds(25);
        }
        if (!pending && (pending = control.take())) {
            const auto cmd = json::parse(pending->payload);
            pending_method = cmd.at("method");
            command_id = request(pending_method, cmd.at("params"));
            poll = now;
        } else if (!pending && now >= poll) {
            poll_id = request(1002, json::object());
            canvas_id = request(2005, json::object());
            poll = now + seconds(3);
        }
    }
    if (pending)
        pending->sent.set_value(false);
    return retry;
}

}} // namespace Slic3r::Web
