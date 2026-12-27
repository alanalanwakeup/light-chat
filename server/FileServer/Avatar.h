#pragma once
#include <json/json.h>
#include <string>
#include <string_view>

namespace lightchat::avatar {
inline constexpr size_t kMaxBytes = 2 * 1024 * 1024;
inline constexpr size_t kMaxBody = (kMaxBytes + 2) / 3 * 4 + 1024;
enum Result { Ok = 0, Invalid = 1, StorageError = 4, TooLarge = 5, NotFound = 404, InvalidTicket = 1010 };

// 下载兼容旧 FileServer 自动生成的编号。上传和绑定仍只接受新版编号。
enum class FileKind { Invalid, Avatar, LegacyAvatar };
FileKind DownloadFile(std::string_view id);
int ViewerId(std::string_view value);

bool ValidRequest(const Json::Value& request);
Result Decode(std::string_view text, std::string& bytes);
Result Normalize(std::string_view bytes, std::string& png);
}
