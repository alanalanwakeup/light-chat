#pragma once
#include <boost/locale/utf.hpp>
#include <string>

namespace lightchat {

inline std::string FriendText(const std::string& input) {
    namespace utf = boost::locale::utf;
    // 与浏览器的 trim 对齐，使用解码后的码点判断空白，按原 UTF-8 字节计长。
    const auto space = [](auto ch) {
        return (ch >= 9 && ch <= 13) || ch == 32 || ch == 0xa0 || ch == 0x1680 ||
            (ch >= 0x2000 && ch <= 0x200a) || ch == 0x2028 || ch == 0x2029 ||
            ch == 0x202f || ch == 0x205f || ch == 0x3000 || ch == 0xfeff;
    };
    auto first = input.end(), last = input.end();
    for (auto it = input.begin(); it != input.end();) {
        const auto start = it;
        const auto ch = utf::utf_traits<char>::decode(it, input.end());
        if (!ch || ch == utf::illegal || ch == utf::incomplete) return {};
        if (!space(ch)) {
            if (first == input.end()) first = start;
            last = it;
        }
    }
    if (last - first > 255) return {};
    std::string value(first, last);
    return value.find_first_of("\r\n") == std::string::npos ? value : std::string{};
}

inline std::string ProfileName(const std::string& input) {
    auto name = FriendText(input);
    return name.size() <= 64 ? name : std::string{};
}

} // namespace lightchat
