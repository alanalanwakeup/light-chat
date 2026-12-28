#pragma once
#include "FileProtocol.h"

class RedisConPool;

namespace lightchat::file {
Result ReadUpload(const Download& request, int sender, const Description& file, Json::Value& response);
Result StoreUpload(RedisConPool& redis, const std::string& body, bool chunk, Json::Value& response);
}
