#pragma once

#include <chrono>
#include <future>
#include <memory>
#include <mutex>
#include <stdexcept>
#include <string>
#include <utility>

namespace Slic3r { namespace Web {

// Single outstanding send. Never retain commands for a subsequent LAN session.
class Control
{
public:
    struct Request {
        std::string payload;
        std::promise<bool> sent;
        std::string response;
    };
    std::string send(std::string payload, bool read_only = false)
    {
        auto request = std::make_shared<Request>();
        request->payload = std::move(payload);
        auto result = request->sent.get_future();
        {
            std::lock_guard lock(m_mutex);
            auto now = std::chrono::steady_clock::now();
            if (m_pending || (!read_only && now < m_next))
                throw std::invalid_argument("Wait for the previous command.");
            if (!read_only) m_next = now + std::chrono::milliseconds(400);
            m_pending = request;
        }
        if (result.wait_for(std::chrono::seconds(4)) != std::future_status::ready) {
            std::lock_guard lock(m_mutex);
            if (m_pending == request)
                m_pending.reset();
            throw std::invalid_argument("Delivery unknown. Check the printer before retrying.");
        }
        if (!result.get())
            throw std::invalid_argument("The printer transport could not send the command.");
        return std::move(request->response);
    }
    std::shared_ptr<Request> take()
    {
        std::lock_guard lock(m_mutex);
        return std::exchange(m_pending, {});
    }
    void disconnect()
    {
        if (auto request = take())
            request->sent.set_value(false);
    }
private:
    std::mutex m_mutex;
    std::shared_ptr<Request> m_pending;
    std::chrono::steady_clock::time_point m_next{};
};

}} // namespace Slic3r::Web
