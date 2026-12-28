#pragma once
#include <json/json.h>
#include <string>
#include <string_view>

namespace lightchat::file {
inline constexpr unsigned kMaxSize = 100 * 1024 * 1024;

bool ValidId(std::string_view id);
bool ValidName(const std::string& name);

struct Description {
    std::string name;
    unsigned size = 0;
};
enum class Kind { Text, File, Invalid };

Kind Inspect(const std::string& key, const std::string& content, Description& file);
void MarkFile(Json::Value& row, const std::string& key, const std::string& content);

inline std::string CompletionKey(const std::string& id) {
    return "file_complete:" + id;
}

// 仅在完整文件改名成功后由 FileServer 写入，文件名不能含换行。
inline std::string Completion(int uid, const std::string& name, unsigned size) {
    return std::to_string(uid) + "\n" + std::to_string(size) + "\n" + name;
}
}
