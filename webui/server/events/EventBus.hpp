#pragma once

#include "http/HttpServer.hpp"

#include <nlohmann/json.hpp>

#include <cstddef>
#include <cstdint>
#include <deque>
#include <memory>
#include <mutex>
#include <string>
#include <vector>

namespace Slic3r { namespace Web {

// The server's events to the client, over the WebSocket at /api/v1/events
// (webui/protocol/events.md). Each event is {"seq", "type", "data"}, numbered from 1 in the order
// published. The bus keeps the latest ones, so a client that reconnects with ?since=<seq> gets what
// it missed, or is told to fetch the state afresh when too much has gone by.
class EventBus
{
public:
    explicit EventBus(std::size_t history = 512);

    // Sends the event to every connected client and returns its number. Any thread.
    uint64_t publish(const std::string& type, nlohmann::json data);
    uint64_t last_seq() const;

    // For HttpServer::websocket("/api/v1/events", …). The bus must outlive the server's I/O.
    WebSocketHandler websocket_handler();

private:
    void open(const std::shared_ptr<WebSocketConnection>& connection);
    void closed(const WebSocketConnection* connection);

    struct Event
    {
        uint64_t    seq;
        std::string text;
    };

    mutable std::mutex                              m_mutex;
    std::size_t                                     m_history;
    uint64_t                                        m_seq = 0;
    std::deque<Event>                               m_events;
    std::vector<std::weak_ptr<WebSocketConnection>> m_clients;
};

}} // namespace Slic3r::Web
