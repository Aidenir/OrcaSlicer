#include "EventBus.hpp"

#include <algorithm>
#include <cstdlib>
#include <utility>

namespace Slic3r { namespace Web {

namespace {

std::string event_text(uint64_t seq, const std::string& type, nlohmann::json data)
{
    return nlohmann::json{{"seq", seq}, {"type", type}, {"data", std::move(data)}}.dump();
}

// The ?since=N of the connection's request; nothing when absent or not a number.
bool parse_since(const std::string& query, uint64_t& since)
{
    size_t start = 0;
    while (start <= query.size()) {
        const size_t      end   = std::min(query.find('&', start), query.size());
        const std::string param = query.substr(start, end - start);
        if (param.rfind("since=", 0) == 0) {
            const std::string value = param.substr(6);
            char*             stop  = nullptr;
            const auto        n     = std::strtoull(value.c_str(), &stop, 10);
            if (value.empty() || *stop != '\0')
                return false;
            since = n;
            return true;
        }
        start = end + 1;
    }
    return false;
}

} // namespace

EventBus::EventBus(std::size_t history) : m_history(std::max<std::size_t>(history, 1)) {}

uint64_t EventBus::publish(const std::string& type, nlohmann::json data)
{
    std::lock_guard<std::mutex> lock(m_mutex);
    const uint64_t              seq  = ++m_seq;
    std::string                 text = event_text(seq, type, std::move(data));
    // Under the lock, so every client gets the events in order.
    m_clients.erase(std::remove_if(m_clients.begin(), m_clients.end(),
                                   [&](const std::weak_ptr<WebSocketConnection>& weak) {
                                       const auto client = weak.lock();
                                       if (client)
                                           client->send(text);
                                       return !client;
                                   }),
                    m_clients.end());
    m_events.push_back({seq, std::move(text)});
    if (m_events.size() > m_history)
        m_events.pop_front();
    return seq;
}

uint64_t EventBus::last_seq() const
{
    std::lock_guard<std::mutex> lock(m_mutex);
    return m_seq;
}

WebSocketHandler EventBus::websocket_handler()
{
    WebSocketHandler handler;
    handler.on_open  = [this](const std::shared_ptr<WebSocketConnection>& connection) { open(connection); };
    handler.on_close = [this](const std::shared_ptr<WebSocketConnection>& connection) { closed(connection.get()); };
    // The client sends nothing the server acts on.
    return handler;
}

void EventBus::open(const std::shared_ptr<WebSocketConnection>& connection)
{
    std::lock_guard<std::mutex> lock(m_mutex);
    uint64_t                    since  = 0;
    bool                        resync = false;
    const bool has_since = parse_since(connection->query(), since);
    if (has_since && since > m_seq) {
        resync = true; // numbered by an earlier run of the server
    } else if (has_since && since < m_seq) {
        // Everything after `since` must still be kept, else the client has missed some.
        const uint64_t oldest = m_events.empty() ? m_seq + 1 : m_events.front().seq;
        if (since + 1 < oldest) {
            resync = true;
        } else {
            for (const Event& event : m_events)
                if (event.seq > since)
                    connection->send(event.text);
        }
    }
    // Last, so a client knows it is up to date: the events it missed came before.
    connection->send(nlohmann::json{{"seq", m_seq}, {"type", "hello"}, {"data", {{"resync", resync}}}}.dump());
    m_clients.push_back(connection);
}

void EventBus::closed(const WebSocketConnection* connection)
{
    std::lock_guard<std::mutex> lock(m_mutex);
    m_clients.erase(std::remove_if(m_clients.begin(), m_clients.end(),
                                   [&](const std::weak_ptr<WebSocketConnection>& weak) {
                                       const auto client = weak.lock();
                                       return !client || client.get() == connection;
                                   }),
                    m_clients.end());
}

}} // namespace Slic3r::Web
