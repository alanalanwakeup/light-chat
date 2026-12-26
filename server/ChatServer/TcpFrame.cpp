#include "TcpFrame.h"
#include <algorithm>

namespace lightchat::frame {
namespace {

// 旧协议用 32000 作为消息 ID 上限，具体 ID 是否注册由业务层判断。
constexpr std::uint16_t kMaxMessageId = 32000;

bool Valid(std::uint16_t id, std::size_t length) noexcept {
    return id <= kMaxMessageId && length > 0 && length <= kMaxBodySize;
}

std::uint16_t Read16(const char* bytes) noexcept {
    const auto high = static_cast<unsigned char>(bytes[0]);
    const auto low = static_cast<unsigned char>(bytes[1]);
    return static_cast<std::uint16_t>((high << 8) | low);
}

void Write16(char* bytes, std::uint16_t value) noexcept {
    bytes[0] = static_cast<char>(value >> 8);
    bytes[1] = static_cast<char>(value & 0xff);
}

}  // namespace

std::optional<Header> DecodeHeader(std::string_view bytes) noexcept {
    if (bytes.size() != kHeaderSize) {
        return std::nullopt;
    }
    const Header header{Read16(bytes.data()), Read16(bytes.data() + 2)};
    if (!Valid(header.id, header.length)) {
        return std::nullopt;
    }
    return header;
}

std::optional<std::string> Encode(std::uint16_t id, std::string_view body) {
    if (!Valid(id, body.size())) {
        return std::nullopt;
    }
    std::string bytes(kHeaderSize, '\0');
    bytes.reserve(kHeaderSize + body.size());
    Write16(bytes.data(), id);
    Write16(bytes.data() + 2, static_cast<std::uint16_t>(body.size()));
    bytes.append(body);
    return bytes;
}

bool StreamDecoder::Feed(std::string_view bytes, const Emit& emit) {
    if (failed_) return false;
    while (!bytes.empty()) {
        // 只缓存当前帧头或正文，不能按整批输入的总长度分配。
        const auto target = header_ ? header_->length : kHeaderSize;
        const auto count = std::min(target - pending_.size(), bytes.size());
        pending_.append(bytes.data(), count);
        bytes.remove_prefix(count);
        if (pending_.size() != target) break;

        if (!header_) {
            header_ = DecodeHeader(pending_);
            if (!header_) {
                failed_ = true;
                return false;
            }
            pending_.clear();
            pending_.reserve(header_->length);
        } else {
            emit(header_->id, pending_);
            pending_.clear();
            header_.reset();
        }
    }
    return true;
}

}  // namespace lightchat::frame
