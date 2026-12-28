#pragma once
#include "FileProtocol.h"

class RedisConPool;
class MySqlPool;

namespace lightchat::file {
Result DownloadChunk(RedisConPool& redis, MySqlPool& mysql, int uid, const std::string& token,
                     const Download& request, Json::Value& response);
}
