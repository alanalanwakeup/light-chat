#include "Avatar.h"
#include "AvatarUrl.h"
#include <charconv>
#include <boost/beast/core/detail/base64.hpp>
#include <png.h>
#include <vector>

namespace lightchat::avatar {
FileKind DownloadFile(std::string_view id) {
    if (id.size() > 40) return FileKind::Invalid;
    if (ValidUrl("media://avatar/" + std::string(id))) return FileKind::Avatar;
    // 旧版 MakeFileId("avatar_") 使用微秒时间戳加十六进制 mt19937_64 输出。
    if (id.substr(0, 7) != "avatar_" || id.size() < 25 || id[23] != '_' ||
        id.substr(7, 16).find_first_not_of("0123456789") != std::string_view::npos ||
        id.find_first_not_of("0123456789abcdef", 24) != std::string_view::npos)
        return FileKind::Invalid;
    return FileKind::LegacyAvatar;
}

int ViewerId(std::string_view value) {
    if (value.empty() || value.front() == '0') return 0;
    int uid = 0;
    const auto end = value.data() + value.size();
    auto parsed = std::from_chars(value.data(), end, uid);
    return parsed.ec == std::errc{} && parsed.ptr == end && uid > 0 ? uid : 0;
}

bool ValidRequest(const Json::Value& request) {
    const auto& uid = request["uid"];
    return request.size() == 5 && (uid.type() == Json::intValue || uid.type() == Json::uintValue) &&
        uid.isInt() && uid.asInt() > 0 && request["token"].isString() &&
        !request["token"].asString().empty() && request["token"].asString().size() <= 128 &&
        request["file_id"] == "" && request["file_name"] == "avatar.png" && request["data"].isString();
}

Result Decode(std::string_view text, std::string& bytes) {
    namespace b64 = boost::beast::detail::base64;
    if (text.empty() || text.size() % 4) return Invalid;
    if (text.size() > b64::encoded_size(kMaxBytes)) return TooLarge;
    bytes.resize(b64::decoded_size(text.size()));
    const auto [size, consumed] = b64::decode(bytes.data(), text.data(), text.size());
    if (size > kMaxBytes) return TooLarge;
    if (!size || consumed + 2 < text.size() || b64::encoded_size(size) != text.size()) return Invalid;
    bytes.resize(size);
    // Beast 遇到无效字符就停止。回编码同时核对填充位置和末尾未用的位。
    std::string canonical(text.size(), 0);
    b64::encode(canonical.data(), bytes.data(), size);
    return canonical == text ? Ok : Invalid;
}

Result Normalize(std::string_view bytes, std::string& png) {
    png_image image{};
    image.version = PNG_IMAGE_VERSION;
    if (!png_image_begin_read_from_memory(&image, bytes.data(), bytes.size())) return Invalid;
    const auto edge = image.width;
    if (edge != image.height || edge > 512) {
        png_image_free(&image);
        return edge > 512 ? TooLarge : Invalid;
    }
    image.format = PNG_FORMAT_RGBA;
    std::vector<unsigned char> pixels(PNG_IMAGE_SIZE(image));
    if (!png_image_finish_read(&image, nullptr, pixels.data(), 0, nullptr)) return Invalid;

    // 只保存解码后的像素，不保留附带的元数据和尾部内容。
    png.resize(PNG_IMAGE_PNG_SIZE_MAX(image));
    auto size = png.size();
    if (!png_image_write_to_memory(&image, png.data(), &size, 0, pixels.data(), 0, nullptr))
        return StorageError;
    png.resize(size);
    return Ok;
}
}
