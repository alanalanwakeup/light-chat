#include "AvatarStore.h"
#include "DownloadStore.h"
#include "UploadStore.h"
#include "MySqlPool.h"
#include "RedisConPool.h"
#include <boost/asio.hpp>
#include <boost/beast.hpp>
#include <csignal>
#include <iostream>
#include <memory>

namespace lightchat::file {
using avatar::Store;
namespace net = boost::asio;
namespace beast = boost::beast;
namespace http = beast::http;
using tcp = net::ip::tcp;

namespace {
class Connection : public std::enable_shared_from_this<Connection> {
public:
    Connection(tcp::socket socket, Store& store) : stream_(std::move(socket)), store_(store) {}

    void Start() {
        parser_.body_limit(avatar::kMaxBody);
        stream_.expires_after(std::chrono::seconds(12));
        http::async_read(stream_, buffer_, parser_, [self = shared_from_this()](auto error, size_t) {
            if (!error) self->Respond();
        });
    }

private:
    void Respond() {
        const auto& request = parser_.get();
        Json::Value result;
        Result error = Invalid;
        if (request.method() == http::verb::post && request.target() == "/avatar/upload" &&
            request[http::field::content_type] == "application/json") {
            error = store_.Upload(request.body(), result);
        } else if (request.method() == http::verb::post &&
                   (request.target() == "/file/upload/init" || request.target() == "/file/upload/chunk") &&
                   request[http::field::content_type] == "application/json") {
            error = StoreUpload(store_.redis, request.body(), request.target() == "/file/upload/chunk", result);
        } else if (request.method() == http::verb::get && request.body().empty()) {
            constexpr beast::string_view avatarPath = "/media/get?file_id=";
            constexpr beast::string_view downloadPath = "/file/download/chunk?";
            const auto target = request.target();
            if (target.starts_with(avatarPath) || target.starts_with(downloadPath)) {
                const auto auth = request[http::field::authorization];
                const auto uid = avatar::ViewerId(std::string(request["X-LightChat-Uid"]));
                if (request.count(http::field::authorization) != 1 || request.count("X-LightChat-Uid") != 1 ||
                    !auth.starts_with("Bearer ")) {
                    error = InvalidTicket;
                } else if (target.starts_with(avatarPath)) {
                    const auto id = std::string(target.substr(avatarPath.size()));
                    error = store_.Download(id, uid, std::string(auth.substr(7)), reply_.body());
                    if (error == Ok) return SendAvatar(id);
                } else if (request.count("X-LightChat-Message") == 1) {
                    Download chunk;
                    error = ParseDownload(std::string(target.substr(downloadPath.size())),
                                          std::string(request["X-LightChat-Message"]), chunk);
                    if (error == Ok) {
                        error = DownloadChunk(store_.redis, store_.mysql, uid,
                                              std::string(auth.substr(7)), chunk, result);
                    }
                }
            }
        }
        result["error"] = error;
        reply_.result(error == Ok ? http::status::ok :
                      error == InvalidTicket ? http::status::unauthorized :
                      error == NotFound ? http::status::not_found :
                      error == OffsetConflict ? http::status::conflict :
                      error == TooLarge ? http::status::payload_too_large :
                      error == StorageError ? http::status::internal_server_error : http::status::bad_request);
        reply_.set(http::field::content_type, "application/json");
        reply_.set(http::field::cache_control, "no-store");
        reply_.body() = result.toStyledString();
        Send();
    }

    void SendAvatar(const std::string& id) {
        // 文件编号不可变。即使浏览器已有副本，也必须先通过本次权限和文件检查。
        const auto tag = '"' + id + '"';
        reply_.set(http::field::cache_control, "private, no-cache");
        reply_.set(http::field::vary, "X-LightChat-Uid");
        reply_.set(http::field::etag, tag);
        if (parser_.get()[http::field::if_none_match] == tag) {
            reply_.body().clear();
            reply_.result(http::status::not_modified);
        } else {
            reply_.result(http::status::ok);
            reply_.set(http::field::content_type, "image/png");
            reply_.set("X-Content-Type-Options", "nosniff");
        }
        Send();
    }

    void Send() {
        reply_.keep_alive(false);
        reply_.prepare_payload();
        http::async_write(stream_, reply_, [self = shared_from_this()](auto, size_t) {
            beast::error_code ignored;
            self->stream_.socket().shutdown(tcp::socket::shutdown_send, ignored);
        });
    }

    beast::tcp_stream stream_;
    Store& store_;
    beast::flat_buffer buffer_;
    http::request_parser<http::string_body> parser_;
    http::response<http::string_body> reply_;
};

void Accept(tcp::acceptor& acceptor, Store& store) {
    acceptor.async_accept([&](auto error, tcp::socket socket) {
        if (error) return;
        std::make_shared<Connection>(std::move(socket), store)->Start();
        Accept(acceptor, store);
    });
}
}

int Run() {
    const auto port = std::stoi(ConfigMgr::Inst()["FileServer"]["Port"]);
    if (port < 1 || port > 65535) return 1;
    RedisConPool redis(1);
    MySqlPool mysql(1);
    Store store{redis, mysql};
    net::io_context loop;
    tcp::acceptor acceptor(loop, {net::ip::address_v4::loopback(), static_cast<unsigned short>(port)});
    net::signal_set signals(loop, SIGINT, SIGTERM);
    signals.async_wait([&](auto, int) { loop.stop(); });
    Accept(acceptor, store);
    std::cout << "FileServer ready" << std::endl;
    loop.run();
    return 0;
}
}

int main() {
    try {
        return lightchat::file::Run();
    } catch (const std::exception&) {
        std::cerr << "FileServer failed" << std::endl;
        return 1;
    }
}
