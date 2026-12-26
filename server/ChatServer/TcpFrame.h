#pragma once

#include <cstddef>
#include <cstdint>
#include <functional>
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

// 只解析 4 字节帧头。
std::optional<Header> DecodeHeader(std::string_view bytes) noexcept;
std::optional<std::string> Encode(std::uint16_t id, std::string_view body);

// 每条连接独享。正文视图仅在回调期间有效。非法帧头令此解码器永久失效。
class StreamDecoder {
public:
    using Emit = std::function<void(std::uint16_t, std::string_view)>;
    bool Feed(std::string_view bytes, const Emit& emit);

private:
    std::optional<Header> header_;
    std::string pending_;
    bool failed_ = false;
};

}  // namespace lightchat::frame
