#pragma once
// A minimal HTTP and WebSocket client for the server tests, on 127.0.0.1.

#include <boost/asio/buffer.hpp>
#include <boost/asio/io_context.hpp>
#include <boost/asio/ip/address.hpp>
#include <boost/asio/ip/tcp.hpp>
#include <boost/beast/core/buffers_to_string.hpp>
#include <boost/beast/core/error.hpp>
#include <boost/beast/core/flat_buffer.hpp>
#include <boost/beast/core/stream_traits.hpp>
#include <boost/beast/core/tcp_stream.hpp>
#include <boost/beast/http/field.hpp>
#include <boost/beast/http/message.hpp>
#include <boost/beast/http/parser.hpp>
#include <boost/beast/http/read.hpp>
#include <boost/beast/http/string_body.hpp>
#include <boost/beast/http/verb.hpp>
#include <boost/beast/http/write.hpp>
#include <boost/beast/websocket/stream.hpp>
#include <boost/beast/websocket/stream_base.hpp>

#include <chrono>
#include <cstdint>
#include <memory>
#include <string>

namespace webui_test {

namespace beast = boost::beast;
namespace http  = boost::beast::http;
using tcp       = boost::asio::ip::tcp;

struct Reply
{
    unsigned    status = 0;
    std::string content_type;
    std::string allow;
    std::string content_length;
    std::string body;
    std::string cookie;
    std::string frame_options;
    std::string csp;
};

// One request over a fresh connection to the server on 127.0.0.1.
inline Reply fetch(uint16_t port, http::verb method, const std::string& target, const std::string& body = {},
                   const std::string& cookie = {}, const std::string& origin = {})
{
    boost::asio::io_context ioc;
    beast::tcp_stream       stream(ioc);
    stream.connect(tcp::endpoint(boost::asio::ip::make_address("127.0.0.1"), port));

    http::request<http::string_body> req{method, target, 11};
    req.set(http::field::host, "127.0.0.1");
    if (!body.empty())
        req.set(http::field::content_type, "application/json");
    if (!cookie.empty())
        req.set(http::field::cookie, cookie);
    if (!origin.empty())
        req.set(http::field::origin, origin);
    req.body() = body;
    req.prepare_payload();
    http::write(stream, req);

    beast::flat_buffer                        buffer;
    http::response_parser<http::string_body> parser;
    parser.body_limit(64u << 20);
    parser.skip(method == http::verb::head);
    http::read(stream, buffer, parser);
    const auto& res = parser.get();

    beast::error_code ec;
    stream.socket().shutdown(tcp::socket::shutdown_both, ec);
    return {res.result_int(), std::string(res[http::field::content_type]), std::string(res[http::field::allow]),
            std::string(res[http::field::content_length]), res.body(), std::string(res[http::field::set_cookie]),
            std::string(res["X-Frame-Options"]), std::string(res["Content-Security-Policy"])};
}

// A WebSocket connection to the server, read synchronously with a deadline.
class WsClient
{
public:
    WsClient(uint16_t port, const std::string& target, const std::string& cookie = "") : m_ws(m_ioc)
    {
        beast::get_lowest_layer(m_ws).connect(tcp::endpoint(boost::asio::ip::make_address("127.0.0.1"), port));
        if (!cookie.empty())
            m_ws.set_option(beast::websocket::stream_base::decorator([cookie](beast::websocket::request_type& req) {
                req.set(http::field::cookie, cookie);
            }));
        m_ws.handshake("127.0.0.1", target);
    }
    ~WsClient()
    {
        beast::error_code ec;
        beast::get_lowest_layer(m_ws).socket().close(ec);
    }

    // The next message; empty when none comes within `timeout` or the connection closed.
    std::string read(std::chrono::milliseconds timeout = std::chrono::milliseconds(5000))
    {
        beast::get_lowest_layer(m_ws).expires_after(timeout);
        beast::flat_buffer buffer;
        beast::error_code  ec;
        m_ws.read(buffer, ec);
        if (ec) {
            m_error = ec;
            return {};
        }
        return beast::buffers_to_string(buffer.data());
    }
    void              write(const std::string& text) { m_ws.write(boost::asio::buffer(text)); }
    beast::error_code error() const { return m_error; }

private:
    boost::asio::io_context                         m_ioc;
    beast::websocket::stream<beast::tcp_stream>     m_ws;
    beast::error_code                               m_error;
};

} // namespace webui_test
