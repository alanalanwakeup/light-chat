#include "Auth.h"
#include "Avatar.h"
#include "AvatarUrl.h"
#include "RedisConPool.h"
#include <boost/asio.hpp>
#include <boost/beast.hpp>
#include <sys/random.h>
#include <csignal>
#include <cstdio>
#include <iostream>
#include <memory>

namespace lightchat::avatar {
namespace net = boost::asio;
namespace beast = boost::beast;
namespace http = beast::http;
using tcp = net::ip::tcp;

namespace {
using Reply = std::unique_ptr<redisReply, decltype(&freeReplyObject)>;

Result Upload(const std::string& body, RedisConPool& pool, Json::Value& response) {
    Json::Value input;
    if (!ParseObject(body, input) || !ValidRequest(input)) return Invalid;
    const int uid = input["uid"].asInt();
    auto* db = pool.getConnection();
    if (!db) return StorageError;
    const auto release = [&pool](redisContext* ctx) { pool.returnConnection(ctx); };
    std::unique_ptr<redisContext, decltype(release)> connection(db, release);
    Reply ticket(static_cast<redisReply*>(redisCommand(db, "GET utoken_%d", uid)), freeReplyObject);
    if (!ticket) return StorageError;
    if (ticket->type != REDIS_REPLY_STRING || !Matches(input["token"].asString(), {ticket->str, ticket->len}))
        return InvalidTicket;

    std::string bytes, png;
    const auto decoded = Decode(input["data"].asString(), bytes);
    if (decoded != Ok) return decoded;
    const auto normalized = Normalize(bytes, png);
    if (normalized != Ok) return normalized;
    unsigned char random[16];
    if (getrandom(random, sizeof(random), 0) != sizeof(random)) return StorageError;
    std::string id = "avatar_";
    for (auto byte : random) {
        constexpr char digits[] = "0123456789abcdef";
        id += digits[byte >> 4];
        id += digits[byte & 15];
    }
    // 仅使用服务生成的名称，在私有工作目录中排他创建。
    const auto path = "avatars/" + id + ".png";
    auto* file = std::fopen(path.c_str(), "wbx");
    if (!file) return StorageError;
    const auto written = std::fwrite(png.data(), 1, png.size(), file);
    const auto url = "media://avatar/" + id;
    if (std::fclose(file) != 0 || written != png.size()) {
        std::remove(path.c_str());
        return StorageError;
    }
    Reply owner(static_cast<redisReply*>(redisCommand(db, "SET %s %d NX EX 3600",
        OwnerKey(url).c_str(), uid)), freeReplyObject);
    if (!owner || owner->type != REDIS_REPLY_STATUS) {
        std::remove(path.c_str());
        return StorageError;
    }
    response["media_url"] = url;
    response["file_id"] = id;
    response["file_name"] = "avatar.png";
    response["file_size"] = static_cast<Json::UInt64>(png.size());
    return Ok;
}

class Connection : public std::enable_shared_from_this<Connection> {
public:
    Connection(tcp::socket socket, RedisConPool& pool) : stream_(std::move(socket)), pool_(pool) {}

    void Start() {
        parser_.body_limit(kMaxBody);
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
            error = Upload(request.body(), pool_, result);
        }
        result["error"] = error;
        reply_.result(error == Ok ? http::status::ok :
                      error == InvalidTicket ? http::status::unauthorized :
                      error == TooLarge ? http::status::payload_too_large :
                      error == StorageError ? http::status::internal_server_error : http::status::bad_request);
        reply_.set(http::field::content_type, "application/json");
        reply_.keep_alive(false);
        reply_.body() = result.toStyledString();
        reply_.prepare_payload();
        http::async_write(stream_, reply_, [self = shared_from_this()](auto, size_t) {
            beast::error_code ignored;
            self->stream_.socket().shutdown(tcp::socket::shutdown_send, ignored);
        });
    }

    beast::tcp_stream stream_;
    RedisConPool& pool_;
    beast::flat_buffer buffer_;
    http::request_parser<http::string_body> parser_;
    http::response<http::string_body> reply_;
};

void Accept(tcp::acceptor& acceptor, RedisConPool& pool) {
    acceptor.async_accept([&](auto error, tcp::socket socket) {
        if (error) return;
        std::make_shared<Connection>(std::move(socket), pool)->Start();
        Accept(acceptor, pool);
    });
}
}

int Run() {
    const auto port = std::stoi(ConfigMgr::Inst()["FileServer"]["Port"]);
    if (port < 1 || port > 65535) return 1;
    RedisConPool pool(1);
    net::io_context loop;
    tcp::acceptor acceptor(loop, {net::ip::address_v4::loopback(), static_cast<unsigned short>(port)});
    net::signal_set signals(loop, SIGINT, SIGTERM);
    signals.async_wait([&](auto, int) { loop.stop(); });
    Accept(acceptor, pool);
    std::cout << "FileServer ready" << std::endl;
    loop.run();
    return 0;
}
}

int main() {
    try {
        return lightchat::avatar::Run();
    } catch (const std::exception&) {
        std::cerr << "FileServer failed" << std::endl;
        return 1;
    }
}
