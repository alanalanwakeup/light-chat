#pragma once
#include "Auth.h"
#include "FileProtocol.h"
#include "RedisConPool.h"
#include <memory>

namespace lightchat::file {
using Reply = std::unique_ptr<redisReply, decltype(&freeReplyObject)>;

inline auto Borrow(RedisConPool& pool) {
    const auto release = [&pool](redisContext* ctx) { pool.returnConnection(ctx); };
    return std::unique_ptr<redisContext, decltype(release)>(pool.getConnection(), release);
}

inline Result CheckTicket(redisContext* db, int uid, const std::string& token) {
    if (!db) return StorageError;
    Reply ticket(static_cast<redisReply*>(redisCommand(db, "GET utoken_%d", uid)), freeReplyObject);
    if (!ticket) return StorageError;
    if (ticket->type != REDIS_REPLY_STRING || !Matches(token, {ticket->str, ticket->len}))
        return InvalidTicket;
    return Ok;
}
}
