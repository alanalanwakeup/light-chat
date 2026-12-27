#include "AvatarStore.h"
#include "Auth.h"
#include "AvatarUrl.h"
#include "MySqlPool.h"
#include "RedisConPool.h"
#include <sys/random.h>
#include <cstdio>
#include <fstream>
#include <memory>

namespace lightchat::avatar {
namespace {
using Reply = std::unique_ptr<redisReply, decltype(&freeReplyObject)>;

auto Borrow(RedisConPool& pool) {
    const auto release = [&pool](redisContext* ctx) { pool.returnConnection(ctx); };
    return std::unique_ptr<redisContext, decltype(release)>(pool.getConnection(), release);
}

Result CheckTicket(redisContext* db, int uid, const std::string& token) {
    if (!db) return StorageError;
    Reply ticket(static_cast<redisReply*>(redisCommand(db, "GET utoken_%d", uid)), freeReplyObject);
    if (!ticket) return StorageError;
    if (ticket->type != REDIS_REPLY_STRING || !Matches(token, {ticket->str, ticket->len}))
        return InvalidTicket;
    return Ok;
}

// 上传归属只用于绑定。下载按当前资料和双方关系判断，旧头像与未保存的上传都不可读。
Result CanRead(MySqlPool& pool, int uid, const std::string& url) {
    auto db = pool.getConnection();
    if (!db) return StorageError;
    Result result = NotFound;
    try {
        std::unique_ptr<sql::PreparedStatement> query(db->prepareStatement(
            "SELECT 1 FROM user WHERE uid=? AND BINARY icon=? "
            "UNION ALL SELECT 1 FROM friend a JOIN friend b "
            "ON b.self_id=a.friend_id AND b.friend_id=a.self_id "
            "JOIN user u ON u.uid=a.friend_id "
            "WHERE a.self_id=? AND a.status=1 AND b.status=1 AND BINARY u.icon=? LIMIT 1"));
        query->setInt(1, uid);
        query->setString(2, url);
        query->setInt(3, uid);
        query->setString(4, url);
        std::unique_ptr<sql::ResultSet> row(query->executeQuery());
        if (row->next()) result = Ok;
    } catch (const sql::SQLException&) {
        result = StorageError;
    }
    pool.returnConnection(std::move(db));
    return result;
}
}

Result Store::Upload(const std::string& body, Json::Value& response) {
    Json::Value input;
    if (!ParseObject(body, input) || !ValidRequest(input)) return Invalid;
    const int uid = input["uid"].asInt();
    auto db = Borrow(redis);
    const auto access = CheckTicket(db.get(), uid, input["token"].asString());
    if (access != Ok) return access;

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
    Reply owner(static_cast<redisReply*>(redisCommand(db.get(), "SET %s %d NX EX 3600",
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

Result Store::Download(const std::string& id, int uid, const std::string& token, std::string& png) {
    const auto kind = DownloadFile(id);
    if (kind == FileKind::Invalid) return Invalid;
    if (!uid || token.empty() || token.size() > 128) return InvalidTicket;
    const auto access = CheckTicket(Borrow(redis).get(), uid, token);
    if (access != Ok) return access;
    const auto allowed = CanRead(mysql, uid, "media://avatar/" + id);
    if (allowed != Ok) return allowed;

    const bool legacy = kind == FileKind::LegacyAvatar;
    std::ifstream file("avatars/" + id + (legacy ? ".bin" : ".png"), std::ios::binary | std::ios::ate);
    const auto size = file.tellg();
    if (size <= 0 || size > static_cast<std::streamoff>(kMaxBytes)) return NotFound;
    std::string bytes(static_cast<size_t>(size), 0);
    if (!file.seekg(0).read(bytes.data(), size)) return StorageError;
    if (legacy) return Normalize(bytes, png) == Ok ? Ok : NotFound;
    png = std::move(bytes);
    return Ok;
}
}
