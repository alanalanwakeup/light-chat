#pragma once
#include "ConnectionPool.h"
#include "ConfigMgr.h"
#include <hiredis.h>
#include <cstring>

struct RedisFree {
    void operator()(redisContext* ctx) const { redisFree(ctx); }
};
using RedisHandle = std::unique_ptr<redisContext, RedisFree>;

class RedisConPool : public ConnectionPool<RedisHandle> {
public:
    explicit RedisConPool(std::size_t size) : ConnectionPool(size) {
        auto redis = ConfigMgr::Inst()["Redis"];
        socket_ = redis["Socket"];
        host_ = redis["Host"];
        port_ = socket_.empty() ? std::stoi(redis["Port"]) : 0;
        pwd_ = redis["Passwd"];
    }

    redisContext* getConnection() {
        return take([this]() -> RedisHandle {
            timeval timeout{2, 0};
            RedisHandle conn(socket_.empty()
                ? redisConnectWithTimeout(host_.c_str(), port_, timeout)
                : redisConnectUnixWithTimeout(socket_.c_str(), timeout));
            if (!conn || conn->err || redisSetTimeout(conn.get(), timeout) != REDIS_OK) return {};
            std::unique_ptr<redisReply, decltype(&freeReplyObject)> reply(
                static_cast<redisReply*>(redisCommand(conn.get(), "AUTH %s", pwd_.c_str())),
                freeReplyObject);
            if (!reply || reply->type != REDIS_REPLY_STATUS || std::strcmp(reply->str, "OK")) return {};
            return conn;
        }).release();
    }

    void returnConnection(redisContext* ctx) {
        RedisHandle conn(ctx);
        if (conn && conn->err) conn.reset();
        put(std::move(conn));
    }

private:
    std::string host_, socket_, pwd_;
    int port_;
};
