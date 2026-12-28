#include "FileMessage.h"
#include "Auth.h"
#include <boost/beast/websocket/detail/utf8_checker.hpp>

namespace lightchat::file {
bool ValidId(std::string_view id) {
    if (id.size() != 36) return false;
    for (size_t i = 0; i < id.size(); ++i) {
        if (i == 8 || i == 13 || i == 18 || i == 23) {
            if (id[i] != '-') return false;
        } else if (std::string_view("0123456789abcdef").find(id[i]) == std::string_view::npos) {
            return false;
        }
    }
    return true;
}

bool ValidName(const std::string& name) {
    if (name.empty() || name.size() > 255 || name == "." || name == ".." ||
        !boost::beast::websocket::detail::check_utf8(name.data(), name.size())) return false;
    for (unsigned char c : name)
        if (c < 32 || c == 127 || c == '/' || c == '\\') return false;
    return true;
}

Kind Inspect(const std::string& key, const std::string& content, Description& file) {
    // Qt 对文件复用同一个 UUID。网页的普通文本用独立的 32 位十六进制消息号，
    // 因此直接粘贴一份文件描述仍然是文本。
    if (!ValidId(key)) return Kind::Text;
    Json::Value body;
    if (!ParseObject(content, body) || body["msg_type"] != "file") return Kind::Text;
    const auto& size = body["file_size"];
    if (body.size() != 4 || body["file_id"] != key || !body["file_name"].isString() ||
        !ValidName(body["file_name"].asString()) ||
        (size.type() != Json::intValue && size.type() != Json::uintValue) ||
        !size.isUInt() || !size.asUInt() || size.asUInt() > kMaxSize) return Kind::Invalid;
    file = {body["file_name"].asString(), size.asUInt()};
    return Kind::File;
}

void MarkFile(Json::Value& row, const std::string& key, const std::string& content) {
    Description file;
    if (Inspect(key, content, file) == Kind::File) row["file_id"] = key;
}
}
