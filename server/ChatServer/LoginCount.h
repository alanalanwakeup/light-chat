#pragma once

#include <algorithm>
#include <charconv>
#include <cstddef>
#include <optional>
#include <string_view>

namespace lightchat {

enum class LoginCountUpdate { Bind, Disconnect, Refresh };

// 网关分配节点时已预留名额，沿用原令牌的重连没有预留。
// 保留尚未兑现的较高计数，定时校准时再回收。任何时候都不能低于已绑定人数。
inline std::optional<std::size_t> NextLoginCount(LoginCountUpdate update, std::size_t active,
                                                 std::string_view stored) {
    if (update == LoginCountUpdate::Refresh) return active;
    if (stored.empty()) return std::nullopt;
    std::size_t count = 0;
    const auto end = stored.data() + stored.size();
    const auto result = std::from_chars(stored.data(), end, count);
    if (result.ec != std::errc{} || result.ptr != end) return std::nullopt;
    if (update == LoginCountUpdate::Disconnect && count > 0) --count;
    return std::max(count, active);
}

}  // namespace lightchat
