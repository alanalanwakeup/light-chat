#pragma once
#include <json/json.h>
#include <string>
#include <string_view>

namespace lightchat::avatar {
inline constexpr size_t kMaxBytes = 2 * 1024 * 1024;
inline constexpr size_t kMaxBody = (kMaxBytes + 2) / 3 * 4 + 1024;
enum Result { Ok = 0, Invalid = 1, StorageError = 4, TooLarge = 5, InvalidTicket = 1010 };

bool ValidRequest(const Json::Value& request);
Result Decode(std::string_view text, std::string& bytes);
Result Normalize(std::string_view bytes, std::string& png);
}
