#include "Mail.h"
#include "Verification.h"
#include "RedisConPool.h"
#include "message.grpc.pb.h"
#include <boost/asio.hpp>
#include <curl/curl.h>
#include <grpcpp/grpcpp.h>
#include <sys/random.h>
#include <csignal>
#include <iostream>
#include <memory>

namespace lightchat::verification {
namespace {
template<class... Args>
auto Command(redisContext* db, const char* format, Args... args) {
    return std::unique_ptr<redisReply, decltype(&freeReplyObject)>(
        static_cast<redisReply*>(redisCommand(db, format, args...)), freeReplyObject);
}

class VerifyService final : public message::VarifyService::Service {
public:
    grpc::Status GetVarifyCode(grpc::ServerContext*, const message::GetVarifyReq* request,
                               message::GetVarifyRsp* reply) override {
        const auto& email = request->email();
        if (!ValidEmail(email)) return {grpc::StatusCode::INVALID_ARGUMENT, "invalid email"};
        reply->set_email(email);
        reply->set_error(Issue(email));
        return grpc::Status::OK;
    }

private:
    Result Issue(const std::string& email) {
        auto* db = pool_.getConnection();
        if (!db) return StorageError;
        const auto release = [this](redisContext* ctx) { pool_.returnConnection(ctx); };
        std::unique_ptr<redisContext, decltype(release)> connection(db, release);
        // 冷却和有效期分开计时。多次点击或两个页面同时请求只允许一次投递。
        const auto wait = Command(db, "SET mail_wait:%s 1 NX EX %d", email.c_str(), kCooldownSeconds);
        if (!wait) return StorageError;
        if (wait->type == REDIS_REPLY_NIL) return TooSoon;
        if (wait->type != REDIS_REPLY_STATUS) return StorageError;

        const auto key = "code_" + email;
        const auto cached = Command(db, "GET %s", key.c_str());
        if (!cached) return StorageError;
        const bool fresh = cached->type == REDIS_REPLY_NIL;
        std::string code;
        if (fresh) {
            std::uint16_t random;
            if (getrandom(&random, sizeof(random), 0) != sizeof(random)) return StorageError;
            code = FormatCode(random);
        } else {
            if (cached->type != REDIS_REPLY_STRING) return StorageError;
            code.assign(cached->str, cached->len);
            const auto ttl = Command(db, "PTTL %s", key.c_str());
            if (!ValidCode(code) || !ttl || ttl->type != REDIS_REPLY_INTEGER || ttl->integer <= 0)
                return StorageError;
        }
        if (!SendMail(socket_, from_, email, code)) return DeliveryError;

        // 首次投递成功后才允许使用。重发不能延长有效期，也不能复活已失效的码。
        if (fresh) {
            const auto saved = Command(db, "SET %s %s NX EX %d", key.c_str(), code.c_str(), kLifetimeSeconds);
            return saved && saved->type == REDIS_REPLY_STATUS ? Sent : StorageError;
        }
        const auto current = Command(db, "GET %s", key.c_str());
        return current && current->type == REDIS_REPLY_STRING &&
               std::string_view(current->str, current->len) == code ? Sent : StorageError;
    }

    RedisConPool pool_{5};
    const std::string socket_ = ConfigMgr::Inst()["Mail"]["Socket"];
    const std::string from_ = ConfigMgr::Inst()["Mail"]["From"];
};
}

int Run() {
    const auto path = ConfigMgr::Inst()["VerifyServer"]["Socket"];
    if (path.empty()) return 1;
    VerifyService service;
    grpc::ServerBuilder builder;
    builder.AddListeningPort("unix:" + path, grpc::InsecureServerCredentials());
    builder.RegisterService(&service);
    auto server = builder.BuildAndStart();
    if (!server) return 1;
    boost::asio::io_context loop;
    boost::asio::signal_set signals(loop, SIGINT, SIGTERM);
    signals.async_wait([&](auto error, int) { server->Shutdown(); });
    std::cout << "VerifyServer ready" << std::endl;
    loop.run();
    server->Wait();
    return 0;
}
} // namespace lightchat::verification

int main() {
    if (curl_global_init(CURL_GLOBAL_DEFAULT) != CURLE_OK) return 1;
    int result = 1;
    try {
        result = lightchat::verification::Run();
    } catch (const std::exception&) {
        std::cerr << "VerifyServer failed" << std::endl;
    }
    curl_global_cleanup();
    return result;
}
