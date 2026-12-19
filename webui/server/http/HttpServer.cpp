#include "HttpServer.hpp"

#include "Authentication.hpp"
#include "StaticFiles.hpp"

#include <boost/asio/buffer.hpp>
#include <boost/asio/dispatch.hpp>
#include <boost/asio/post.hpp>
#include <boost/asio/executor_work_guard.hpp>
#include <boost/asio/io_context.hpp>
#include <boost/asio/ip/address.hpp>
#include <boost/asio/ip/tcp.hpp>
#include <boost/asio/socket_base.hpp>
#include <boost/asio/strand.hpp>
#include <boost/beast/core/error.hpp>
#include <boost/beast/core/buffers_to_string.hpp>
#include <boost/beast/core/flat_buffer.hpp>
#include <boost/beast/core/stream_traits.hpp>
#include <boost/beast/core/tcp_stream.hpp>
#include <boost/beast/http/error.hpp>
#include <boost/beast/http/field.hpp>
#include <boost/beast/http/message.hpp>
#include <boost/beast/http/parser.hpp>
#include <boost/beast/http/read.hpp>
#include <boost/beast/http/status.hpp>
#include <boost/beast/http/string_body.hpp>
#include <boost/beast/http/verb.hpp>
#include <boost/beast/http/write.hpp>
#include <boost/beast/websocket/rfc6455.hpp>
#include <boost/beast/websocket/stream.hpp>
#include <boost/beast/websocket/stream_base.hpp>
#include <nlohmann/json.hpp>

#include <deque>
#include <exception>
#include <fstream>
#include <iterator>
#include <map>
#include <mutex>
#include <optional>
#include <thread>
#include <algorithm>
#include <utility>
#include <vector>

namespace Slic3r { namespace Web {

namespace net   = boost::asio;
namespace beast = boost::beast;
namespace http  = boost::beast::http;
namespace ws    = boost::beast::websocket;
using tcp       = boost::asio::ip::tcp;

using BeastRequest  = http::request<http::string_body>;
using BeastResponse = http::response<http::string_body>;

HttpResponse HttpResponse::error(unsigned status, const std::string& code, const std::string& message)
{
    return json(status, nlohmann::json{{"error", code}, {"message", message}}.dump());
}

namespace {

std::optional<std::string> read_file(const std::filesystem::path& path)
{
    std::ifstream file(path, std::ios::binary);
    if (!file)
        return std::nullopt;
    return std::string(std::istreambuf_iterator<char>(file), std::istreambuf_iterator<char>());
}

std::vector<std::string> split_path(const std::string& path)
{
    std::vector<std::string> segments;
    size_t                   start = 0;
    while (start <= path.size()) {
        const size_t end = std::min(path.find('/', start), path.size());
        segments.push_back(path.substr(start, end - start));
        start = end + 1;
    }
    return segments;
}

std::string session_token(const BeastRequest& request)
{
    constexpr char name[] = "orca_session=";
    constexpr size_t length = sizeof(name) - 1;
    const std::string cookies(request[http::field::cookie]);
    for (size_t start = 0; start < cookies.size();) {
        const size_t end = cookies.find(';', start);
        const size_t key = cookies.find_first_not_of(" \t", start);
        if (key != std::string::npos && cookies.compare(key, length, name) == 0)
            return cookies.substr(key + length, end - key - length);
        if (end == std::string::npos)
            break;
        start = end + 1;
    }
    return {};
}

bool same_origin(const BeastRequest& request)
{
    const std::string host(request[http::field::host]);
    const std::string origin(request[http::field::origin]);
    const auto site = request["Sec-Fetch-Site"];
    if (!site.empty() && site != "same-origin" && site != "none")
        return false;
    // Non-browser clients may omit Origin. Browsers send it on writes and upgrades.
    if (origin.empty())
        return site.empty() || request.method() == http::verb::get || request.method() == http::verb::head;
    return !host.empty() && (origin == "https://" + host || origin == "http://" + host);
}

bool is_parameter(const std::string& segment)
{
    return segment.size() > 2 && segment.front() == '{' && segment.back() == '}';
}

} // namespace

// Owns the io_context, so every pending handler, and with it every Session, goes before the rest of it.
struct HttpServer::Impl
{
    Options                                   options;
    std::unique_ptr<Authentication>           auth;
    std::optional<StaticFiles>                static_files;
    std::map<std::string, std::map<std::string, Handler>> routes; // path → method → handler
    struct PatternRoute
    {
        std::vector<std::string>       segments; // "{name}" for a parameter
        std::map<std::string, Handler> methods;
    };
    std::vector<PatternRoute>                 pattern_routes; // in the order they were added
    std::map<std::string, WebSocketHandler>   websockets;     // path → handler
    net::io_context                           ioc;
    net::executor_work_guard<net::io_context::executor_type> work{ioc.get_executor()};
    tcp::acceptor                             acceptor{ioc};
    std::vector<std::thread>                  threads;
    std::mutex                                stop_mutex;
    bool                                      stopped = false;

    explicit Impl(Options opts) : options(std::move(opts))
    {
        if (options.static_root)
            static_files.emplace(*options.static_root);
    }

    void report(const std::string& what, const beast::error_code& ec) const
    {
        if (options.on_error)
            options.on_error(what + ": " + ec.message());
    }

    void do_accept();
    BeastResponse handle(BeastRequest&& request) const;
    HttpResponse  handle_api(const BeastRequest& request) const;
    // The handlers for a path, with its parameters; nullptr when no route matches.
    const std::map<std::string, Handler>* find_route(const std::string& path, std::map<std::string, std::string>& params) const;
    HttpResponse  handle_static(const BeastRequest& request) const;
};

namespace {

// A connection after its WebSocket handshake. Everything runs on the connection's strand; send()
// and close() post onto it from other threads.
class WebSocketSession : public WebSocketConnection, public std::enable_shared_from_this<WebSocketSession>
{
public:
    WebSocketSession(tcp::socket&& socket, const HttpServer::Impl* server, const WebSocketHandler* handler, std::string query)
        : m_ws(std::move(socket)), m_server(server), m_handler(handler), m_query(std::move(query))
    {}

    void run(BeastRequest&& request)
    {
        // The HTTP read timeout no longer applies: the stream pings an idle client instead.
        beast::get_lowest_layer(m_ws).expires_never();
        m_ws.set_option(ws::stream_base::timeout::suggested(beast::role_type::server));
        m_ws.set_option(ws::stream_base::decorator([](ws::response_type& res) { res.set(http::field::server, "orca-server"); }));
        m_token = session_token(request);
        auto req = std::make_shared<BeastRequest>(std::move(request));
        m_ws.async_accept(*req, [self = shared_from_this(), req](beast::error_code ec) {
            if (ec)
                return;
            self->m_open = true;
            if (self->m_handler->on_open)
                self->m_handler->on_open(self);
            self->do_read();
        });
    }

    void send(std::string text) override
    {
        net::post(m_ws.get_executor(), [self = shared_from_this(), text = std::move(text)]() mutable {
            if (!self->m_open || self->m_closing)
                return;
            if (self->m_queue.size() >= self->m_server->options.max_queued)
                return self->start_close(ws::close_code::try_again_later);
            self->m_queue.push_back(std::move(text));
            if (self->m_queue.size() == 1)
                self->do_write();
        });
    }

    void close() override
    {
        net::post(m_ws.get_executor(), [self = shared_from_this()] { self->start_close(ws::close_code::normal); });
    }

    std::string query() const override { return m_query; }

private:
    void do_read()
    {
        m_ws.async_read(m_buffer, [self = shared_from_this()](beast::error_code ec, std::size_t) {
            if (ec)
                return self->finish();
            if (!self->authorized()) {
                self->m_buffer.consume(self->m_buffer.size());
                self->start_close(ws::close_code::policy_error);
                return self->do_read();
            }
            if (self->m_handler->on_message)
                self->m_handler->on_message(self, beast::buffers_to_string(self->m_buffer.data()));
            self->m_buffer.consume(self->m_buffer.size());
            self->do_read();
        });
    }

    bool authorized() const { return !m_server->auth || m_server->auth->allowed(m_token); }

    void do_write()
    {
        if (!authorized()) {
            m_queue.clear();
            return start_close(ws::close_code::policy_error);
        }
        m_ws.text(true);
        m_ws.async_write(net::buffer(m_queue.front()), [self = shared_from_this()](beast::error_code ec, std::size_t) {
            self->m_queue.pop_front();
            if (ec)
                return self->m_queue.clear();
            if (!self->m_queue.empty())
                self->do_write();
            else if (self->m_closing)
                self->do_close();
        });
    }

    // One write at a time, a close included: the close waits for the message being written.
    void start_close(ws::close_code code)
    {
        if (!m_open || m_closing)
            return;
        m_closing    = true;
        m_close_code = code;
        if (m_queue.empty())
            return do_close();
        m_queue.erase(m_queue.begin() + 1, m_queue.end());
    }

    void do_close()
    {
        m_ws.async_close(m_close_code, [self = shared_from_this()](beast::error_code) {});
    }

    // The read loop ends when the connection does, whichever side closed it.
    void finish()
    {
        m_open = false;
        if (m_handler->on_close)
            m_handler->on_close(shared_from_this());
    }

    ws::stream<beast::tcp_stream> m_ws;
    const HttpServer::Impl*       m_server;
    const WebSocketHandler*       m_handler;
    std::string                   m_query;
    std::string                   m_token;
    beast::flat_buffer            m_buffer;
    std::deque<std::string>       m_queue;
    bool                          m_open    = false;
    bool                          m_closing = false;
    ws::close_code                m_close_code = ws::close_code::normal;
};

// One connection. It reads a request, writes the reply, and repeats while the client keeps it alive.
class Session : public std::enable_shared_from_this<Session>
{
public:
    // `server` outlives the session: the session lives only in handlers of the server's io_context.
    Session(tcp::socket&& socket, const HttpServer::Impl* server) : m_stream(std::move(socket)), m_server(server)
    {}

    void run()
    {
        net::dispatch(m_stream.get_executor(), [self = shared_from_this()] { self->do_read(); });
    }

private:
    void do_read()
    {
        m_parser.emplace();
        m_parser->body_limit(m_server->options.max_body);
        m_stream.expires_after(m_server->options.timeout);
        http::async_read_header(m_stream, m_buffer, *m_parser, [self = shared_from_this()](beast::error_code ec, std::size_t) {
            self->on_header(ec);
        });
    }

    void on_header(beast::error_code ec)
    {
        if (ec || m_parser->is_done())
            return on_read(ec);
        // Only authorized uploads need the large model limit. Check before Beast allocates the body.
        const auto& request = m_parser->get();
        if (m_server->auth && (request.target().substr(0, 12) == "/api/v1/auth" || !same_origin(request) ||
                               !m_server->auth->allowed(session_token(request)))) {
            if (m_parser->content_length().value_or(0) > Authentication::max_body)
                return on_read(http::error::body_limit);
            m_parser->body_limit(std::min(m_server->options.max_body, Authentication::max_body));
        }
        http::async_read(m_stream, m_buffer, *m_parser,
                         [self = shared_from_this()](beast::error_code ec, std::size_t) { self->on_read(ec); });
    }

    void on_read(beast::error_code ec)
    {
        if (ec == http::error::end_of_stream || ec == beast::error::timeout)
            return do_close();
        if (ec == http::error::body_limit) {
            BeastResponse res{http::status::payload_too_large, 11};
            res.set(http::field::content_type, "application/json");
            res.body() = HttpResponse::error(413, "payload_too_large", "The request body is too large.").body;
            res.keep_alive(false);
            res.prepare_payload();
            return send(std::move(res));
        }
        if (ec)
            return do_close();
        if (ws::is_upgrade(m_parser->get())) {
            const std::string target(m_parser->get().target());
            const size_t      query_at = target.find('?');
            const auto        handler  = m_server->websockets.find(target.substr(0, query_at));
            if (handler != m_server->websockets.end() &&
                (!m_server->auth || (same_origin(m_parser->get()) && m_server->auth->allowed(session_token(m_parser->get()))))) {
                const std::string query = query_at == std::string::npos ? std::string() : target.substr(query_at + 1);
                std::make_shared<WebSocketSession>(m_stream.release_socket(), m_server, &handler->second, query)
                    ->run(m_parser->release());
                return;
            }
        }
        send(m_server->handle(m_parser->release()));
    }

    void send(BeastResponse&& response)
    {
        auto res = std::make_shared<BeastResponse>(std::move(response));
        m_stream.expires_after(m_server->options.timeout);
        http::async_write(m_stream, *res, [self = shared_from_this(), res](beast::error_code ec, std::size_t) {
            if (ec)
                return self->do_close();
            if (res->need_eof())
                return self->do_close();
            self->do_read();
        });
    }

    void do_close()
    {
        beast::error_code ec;
        m_stream.socket().shutdown(tcp::socket::shutdown_send, ec);
    }

    beast::tcp_stream                              m_stream;
    beast::flat_buffer                             m_buffer;
    std::optional<http::request_parser<http::string_body>> m_parser;
    const HttpServer::Impl*                        m_server;
};

} // namespace

void HttpServer::Impl::do_accept()
{
    acceptor.async_accept(net::make_strand(ioc), [this](beast::error_code ec, tcp::socket socket) {
        if (ec == net::error::operation_aborted)
            return; // stop()
        if (ec)
            report("accept", ec);
        else
            std::make_shared<Session>(std::move(socket), this)->run();
        do_accept();
    });
}

BeastResponse HttpServer::Impl::handle(BeastRequest&& request) const
{
    const std::string target(request.target());
    const bool        is_api = target == "/api" || target.rfind("/api/", 0) == 0;
    HttpResponse      reply;
    try {
        reply = is_api ? handle_api(request) : handle_static(request);
    } catch (const std::exception& ex) {
        reply = HttpResponse::error(500, "internal_error", ex.what());
    }

    BeastResponse res{static_cast<http::status>(reply.status), request.version()};
    res.set(http::field::server, "orca-server");
    res.set(http::field::content_type, reply.content_type);
    res.set("X-Content-Type-Options", "nosniff");
    // The API's answers are live state; the client's files change with every build of it.
    res.set(http::field::cache_control, is_api ? "no-store" : "no-cache");
    // No page may frame the UI, unless the operator allows pages of the same origin. The CSP is the
    // current way to say it; X-Frame-Options is kept for older browsers.
    res.set("X-Frame-Options", options.allow_same_origin_framing ? "SAMEORIGIN" : "DENY");
    res.set("Content-Security-Policy", options.allow_same_origin_framing ? "frame-ancestors 'self'" : "frame-ancestors 'none'");
    for (const auto& [name, value] : reply.headers)
        res.set(name, value);
    res.keep_alive(request.keep_alive());
    if (request.method() == http::verb::head) {
        res.content_length(reply.body.size());
    } else {
        res.body() = std::move(reply.body);
        res.prepare_payload();
    }
    return res;
}

HttpResponse HttpServer::Impl::handle_api(const BeastRequest& request) const
{
    const std::string target(request.target());
    const size_t      query_at = target.find('?');
    HttpRequest       req;
    req.method       = std::string(request.method_string());
    req.path         = target.substr(0, query_at);
    if (auth) {
        if (!same_origin(request))
            return HttpResponse::error(403, "invalid_origin", "Use the same origin as the Web UI.");
        const auto token = session_token(request);
        if (req.path == "/api/v1/auth") {
            if (req.method == "POST" && request[http::field::content_type] != "application/json")
                return HttpResponse::error(415, "expected_json", "Send application/json.");
            const bool secure = request[http::field::origin].substr(0, 8) == "https://" || request["X-Forwarded-Proto"] == "https";
            return auth->handle(req.method, request.body(), token, secure);
        }
        if (req.path != "/api/v1/health" && !auth->allowed(token))
            return HttpResponse::error(401, "login_required", "Sign in to OrcaSlicer.");
    }
    req.query        = query_at == std::string::npos ? std::string() : target.substr(query_at + 1);
    req.content_type = std::string(request[http::field::content_type]);
    req.project_id   = std::string(request["X-Orca-Project"]);
    req.body         = request.body();

    const std::map<std::string, Handler>* methods = find_route(req.path, req.params);
    if (methods == nullptr) {
        if (websockets.count(req.path) != 0)
            return HttpResponse::error(426, "upgrade_required", req.path + " takes WebSocket connections only.");
        return HttpResponse::error(404, "not_found", "No API endpoint at " + req.path + ".");
    }
    // HEAD is answered by the GET handler, without the body.
    const std::string method  = req.method == "HEAD" ? "GET" : req.method;
    const auto        handler = methods->find(method);
    if (handler == methods->end()) {
        std::string allow;
        for (const auto& [m, h] : *methods)
            allow += (allow.empty() ? "" : ", ") + m + (m == "GET" ? ", HEAD" : "");
        HttpResponse reply = HttpResponse::error(405, "method_not_allowed", req.method + " is not allowed on " + req.path + ".");
        reply.headers.emplace_back("Allow", allow);
        return reply;
    }
    return handler->second(req);
}

const std::map<std::string, HttpServer::Handler>* HttpServer::Impl::find_route(const std::string& path,
                                                                            std::map<std::string, std::string>& params) const
{
    if (const auto exact = routes.find(path); exact != routes.end())
        return &exact->second;
    const std::vector<std::string> segments = split_path(path);
    for (const PatternRoute& route : pattern_routes) {
        if (route.segments.size() != segments.size())
            continue;
        std::map<std::string, std::string> found;
        bool                               match = true;
        for (size_t i = 0; match && i < segments.size(); ++i) {
            if (!is_parameter(route.segments[i])) {
                match = route.segments[i] == segments[i];
            } else if (const auto value = percent_decode(segments[i]); value && !value->empty()) {
                found[route.segments[i].substr(1, route.segments[i].size() - 2)] = *value;
            } else {
                match = false;
            }
        }
        if (match) {
            params = std::move(found);
            return &route.methods;
        }
    }
    return nullptr;
}

HttpResponse HttpServer::Impl::handle_static(const BeastRequest& request) const
{
    if (request.method() != http::verb::get && request.method() != http::verb::head)
        return {405, "text/plain; charset=utf-8", "Method not allowed\n", {{"Allow", "GET, HEAD"}}};
    const std::string target(request.target());
    std::optional<std::filesystem::path> file;
    if (static_files)
        file = static_files->resolve(target);
    std::optional<std::string> content;
    if (file)
        content = read_file(*file);
    if (!content)
        return {404, "text/plain; charset=utf-8", "Not found\n", {}};
    return {200, std::string(mime_type(*file)), std::move(*content), {}};
}

HttpServer::HttpServer(Options options) : m_impl(std::make_unique<Impl>(std::move(options))) {}

HttpServer::~HttpServer() { stop(); }

void HttpServer::route(const std::string& method, const std::string& path, Handler handler)
{
    std::vector<std::string> segments = split_path(path);
    if (std::none_of(segments.begin(), segments.end(), is_parameter)) {
        m_impl->routes[path][method] = std::move(handler);
        return;
    }
    auto& patterns = m_impl->pattern_routes;
    auto  same     = std::find_if(patterns.begin(), patterns.end(), [&](const Impl::PatternRoute& r) { return r.segments == segments; });
    if (same == patterns.end())
        same = patterns.insert(patterns.end(), Impl::PatternRoute{std::move(segments), {}});
    same->methods[method] = std::move(handler);
}

void HttpServer::websocket(const std::string& path, WebSocketHandler handler)
{
    m_impl->websockets[path] = std::move(handler);
}

bool HttpServer::start(std::string& error)
{
    beast::error_code ec;
    if (m_impl->options.auth_file) {
        try {
            m_impl->auth = std::make_unique<Authentication>(*m_impl->options.auth_file);
        } catch (const std::exception& ex) {
            error = ex.what();
            return false;
        }
    }
    const auto        address = net::ip::make_address(m_impl->options.address, ec);
    if (ec) {
        error = "invalid listen address '" + m_impl->options.address + "': " + ec.message();
        return false;
    }
    const tcp::endpoint endpoint{address, m_impl->options.port};
    auto&               acceptor = m_impl->acceptor;
    if (acceptor.open(endpoint.protocol(), ec) || acceptor.set_option(net::socket_base::reuse_address(true), ec) ||
        acceptor.bind(endpoint, ec) || acceptor.listen(net::socket_base::max_listen_connections, ec)) {
        error = "cannot listen on " + m_impl->options.address + ":" + std::to_string(m_impl->options.port) + ": " + ec.message();
        acceptor.close(ec);
        return false;
    }
    m_impl->do_accept();
    for (int i = 0; i < std::max(1, m_impl->options.threads); ++i)
        m_impl->threads.emplace_back([impl = m_impl.get()] { impl->ioc.run(); });
    return true;
}

void HttpServer::stop()
{
    {
        std::lock_guard<std::mutex> lock(m_impl->stop_mutex);
        if (m_impl->stopped)
            return;
        m_impl->stopped = true;
    }
    m_impl->work.reset();
    m_impl->ioc.stop();
    for (std::thread& thread : m_impl->threads)
        thread.join();
    m_impl->threads.clear();
    // No I/O thread runs any more, so the acceptor can be closed from here. The open connections
    // go with the io_context's pending handlers when Impl is destroyed.
    beast::error_code ec;
    m_impl->acceptor.close(ec);
}

uint16_t HttpServer::port() const
{
    beast::error_code ec;
    const auto        endpoint = m_impl->acceptor.local_endpoint(ec);
    return ec ? 0 : endpoint.port();
}

}} // namespace Slic3r::Web
