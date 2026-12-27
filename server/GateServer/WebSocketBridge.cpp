#include "WebSocketBridge.h"
#include "ConfigMgr.h"

#include <boost/asio/read.hpp>
#include <boost/asio/write.hpp>
#include <boost/beast/core.hpp>
#include <boost/beast/websocket.hpp>
#include <array>
#include <chrono>
#include <memory>
#include <sstream>
#include <stdexcept>

namespace lightchat::web {
namespace net = boost::asio;
namespace beast = boost::beast;
namespace ws = beast::websocket;
using tcp = net::ip::tcp;
using Request = beast::http::request<beast::http::dynamic_body>;

const Routes& ConfiguredRoutes() {
    static const auto routes = [] {
        auto& config = ConfigMgr::Inst();
        const auto origin = config["WebSocket"]["Origin"];
        Routes result(origin);
        if (origin.empty()) return result;
        const auto list = config["chatservers"]["Name"];
        if (list.empty() || list.back() == ',') {
            throw std::invalid_argument("Missing WebSocket nodes");
        }
        std::istringstream names(list);
        std::string section;
        while (std::getline(names, section, ',')) {
            auto node = config[section];
            result.Add(node["Name"], node["Host"], node["Port"]);
        }
        return result;
    }();
    return routes;
}

namespace {

// 两端都在 GateServer 的同一条 I/O 工作线程上。每个方向写完一帧再读下一帧，
// 慢速接收端只会阻塞本连接上的这个方向，不会堆积待发送的消息。
class Bridge : public std::enable_shared_from_this<Bridge> {
public:
    explicit Bridge(tcp::socket socket)
        : browser_(std::move(socket)), chat_(browser_.get_executor()) {}

    void Start(Request request, tcp::endpoint endpoint) {
        browser_.read_message_max(kMaxWebSize);
        browser_.set_option(ws::stream_base::timeout::suggested(beast::role_type::server));
        auto handshake = std::make_shared<Request>(std::move(request));
        browser_.async_accept(*handshake,
            [self = shared_from_this(), handshake, endpoint](beast::error_code ec) {
                if (ec) return self->Stop();
                self->Connect(endpoint);
            });
    }

private:
    void Connect(tcp::endpoint endpoint) {
        chat_.expires_after(std::chrono::seconds(5));
        chat_.async_connect(endpoint, [self = shared_from_this()](beast::error_code ec) {
            if (ec) return self->Stop();
            self->chat_.expires_never();
            self->ReadBrowser();
            self->ReadHeader();
        });
    }

    void ReadBrowser() {
        browser_.async_read(input_, [self = shared_from_this()](beast::error_code ec, std::size_t) {
            if (ec || self->stopped_) return self->Stop();
            if (!self->browser_.got_text()) return self->Reject(ws::close_code::unknown_data);
            auto packet = ToTcp(beast::buffers_to_string(self->input_.data()));
            if (!packet) return self->Reject(ws::close_code::policy_error);
            self->input_.consume(self->input_.size());
            self->packet_ = std::move(*packet);
            net::async_write(self->chat_, net::buffer(self->packet_),
                [self](beast::error_code error, std::size_t) {
                    if (error || self->stopped_) return self->Stop();
                    self->ReadBrowser();
                });
        });
    }

    void ReadHeader() {
        net::async_read(chat_, net::buffer(header_),
            [self = shared_from_this()](beast::error_code ec, std::size_t) {
                if (ec || self->stopped_) return self->Stop();
                const auto header = frame::DecodeHeader({self->header_.data(), self->header_.size()});
                if (!header) return self->Stop();
                self->ReadBody(*header);
            });
    }

    void ReadBody(frame::Header header) {
        body_.resize(header.length);
        net::async_read(chat_, net::buffer(body_),
            [self = shared_from_this(), header](beast::error_code ec, std::size_t) {
                if (ec || self->stopped_) return self->Stop();
                auto message = ToWeb(header.id, self->body_);
                if (!message) return self->Stop();
                self->message_ = std::move(*message);
                self->browser_.text(true);
                self->browser_.async_write(net::buffer(self->message_),
                    [self](beast::error_code error, std::size_t) {
                        if (error || self->stopped_) return self->Stop();
                        self->ReadHeader();
                    });
            });
    }

    void Reject(ws::close_code reason) {
        // 先取消上游读取，再让浏览器收到明确的关闭码。
        stopped_ = true;
        beast::error_code ignored;
        chat_.socket().close(ignored);
        browser_.async_close(reason, [self = shared_from_this()](beast::error_code) {
            beast::error_code ignored;
            self->browser_.next_layer().close(ignored);
        });
    }

    void Stop() {
        if (stopped_) return;
        stopped_ = true;
        beast::error_code ignored;
        chat_.socket().close(ignored);
        browser_.next_layer().close(ignored);
    }

    ws::stream<tcp::socket> browser_;
    beast::tcp_stream chat_;
    bool stopped_ = false;
    beast::flat_buffer input_{kMaxWebSize};
    std::string packet_;
    std::array<char, frame::kHeaderSize> header_{};
    std::string body_, message_;
};

}  // namespace

void Upgrade(tcp::socket socket, Request request, tcp::endpoint endpoint) {
    std::make_shared<Bridge>(std::move(socket))->Start(std::move(request), endpoint);
}

}  // namespace lightchat::web
