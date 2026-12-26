#pragma once

#include <cstddef>
#include <cstdint>
#include <optional>
#include <string>
#include <string_view>

namespace lightchat::frame {

inline constexpr std::size_t kHeaderSize = 4;
inline constexpr std::size_t kMaxBodySize = 32000;

struct Header {
    std::uint16_t id;
    std::uint16_t length;
};

// 只解析 4 字节帧头。正文由会话按返回的长度读取。
std::optional<Header> DecodeHeader(std::string_view bytes) noexcept;
std::optional<std::string> Encode(std::uint16_t id, std::string_view body);

}  // namespace lightchat::frame
