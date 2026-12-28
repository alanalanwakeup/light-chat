#pragma once
#include "Avatar.h"

class MySqlPool;
class RedisConPool;

namespace lightchat::avatar {
struct Store {
    RedisConPool& redis;
    MySqlPool& mysql;

    file::Result Upload(const std::string& body, Json::Value& response);
    file::Result Download(const std::string& id, int uid, const std::string& token, std::string& png);
};
}
