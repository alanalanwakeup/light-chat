#pragma once
#include <string>
#include <string_view>

namespace lightchat::avatar {
inline constexpr std::string_view kPrefix = "media://avatar/avatar_";

inline bool ValidUrl(std::string_view url) {
    return url.size() == kPrefix.size() + 32 && url.substr(0, kPrefix.size()) == kPrefix &&
        url.find_first_not_of("0123456789abcdef", kPrefix.size()) == std::string_view::npos;
}

inline std::string OwnerKey(const std::string& url) {
    return "avatar_owner:" + url;
}
}
