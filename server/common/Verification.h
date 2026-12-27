#pragma once
#include <cstdint>
#include <string>
#include <string_view>

namespace lightchat::verification {

inline constexpr int kLifetimeSeconds = 600;
inline constexpr int kCooldownSeconds = 10;
enum Result { Sent = 0, StorageError = 1, DeliveryError = 2, TooSoon = 3 };

inline bool ValidEmail(std::string_view address) {
    const auto at = address.find('@');
    if (address.size() > 254 || at == 0 || at > 64) return false;
    const auto local = address.substr(0, at);
    auto domain = address.substr(at + 1);
    constexpr auto letters = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
    if (local.front() == '.' || local.back() == '.' || local.find("..") != address.npos ||
        local.find_first_not_of(std::string(letters) + "._+-") != address.npos ||
        domain.find('.') == address.npos) return false;
    while (true) {
        const auto dot = domain.find('.');
        const auto label = domain.substr(0, dot);
        if (label.empty() || label.size() > 63 || label.front() == '-' || label.back() == '-' ||
            label.find_first_not_of(std::string(letters) + "-") != address.npos) return false;
        if (dot == address.npos) return true;
        domain.remove_prefix(dot + 1);
    }
}

inline constexpr char kHex[] = "0123456789abcdef";

inline std::string FormatCode(std::uint16_t value) {
    std::string code(4, '0');
    for (auto i = code.rbegin(); i != code.rend(); ++i, value >>= 4) *i = kHex[value & 15];
    return code;
}

inline bool ValidCode(std::string_view code) {
    return code.size() == 4 && code.find_first_not_of(kHex) == code.npos;
}

inline std::string MailText(const std::string& code) {
    return "您的验证码为 " + code + "。自首次发送起 " + std::to_string(kLifetimeSeconds / 60)
        + " 分钟内有效，重新获取不会延长有效期。";
}

} // namespace lightchat::verification
