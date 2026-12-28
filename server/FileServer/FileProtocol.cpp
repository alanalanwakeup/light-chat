#include "FileProtocol.h"
#include <algorithm>
#include <charconv>
#include <boost/beast/core/detail/base64.hpp>

namespace lightchat::file {
namespace {
template<typename T>
bool Decimal(std::string_view value, T& number) {
    if (value.empty()) return false;
    const auto end = value.data() + value.size();
    auto parsed = std::from_chars(value.data(), end, number);
    return parsed.ec == std::errc{} && parsed.ptr == end;
}

bool Integer(const Json::Value& value) {
    return value.type() == Json::intValue || value.type() == Json::uintValue;
}
}

Result DecodeBase64(std::string_view text, size_t limit, std::string& bytes) {
    namespace b64 = boost::beast::detail::base64;
    if (text.empty() || text.size() % 4) return Invalid;
    if (text.size() > b64::encoded_size(limit)) return TooLarge;
    bytes.resize(b64::decoded_size(text.size()));
    const auto [size, consumed] = b64::decode(bytes.data(), text.data(), text.size());
    if (size > limit) return TooLarge;
    if (!size || consumed + 2 < text.size() || b64::encoded_size(size) != text.size()) return Invalid;
    bytes.resize(size);
    // Beast 遇到无效字符就停止。回编码同时核对填充位置和末尾未用的位。
    std::string canonical(text.size(), 0);
    b64::encode(canonical.data(), bytes.data(), size);
    return canonical == text ? Ok : Invalid;
}

bool ValidIdentity(const Json::Value& input) {
    const auto& uid = input["uid"];
    return Integer(uid) && uid.isInt() && uid.asInt() > 0 && input["token"].isString() &&
        !input["token"].asString().empty() && input["token"].asString().size() <= 128;
}

Result ParseDownload(std::string_view query, std::string_view message, Download& request) {
    constexpr std::string_view prefix = "file_id=", separator = "&offset=";
    const auto pos = query.find(separator);
    if (query.substr(0, prefix.size()) != prefix || pos == std::string_view::npos ||
        !Decimal(message, request.message) || request.message <= 0 ||
        !Decimal(query.substr(pos + separator.size()), request.offset)) return Invalid;
    request.id = query.substr(prefix.size(), pos - prefix.size());
    return ValidId(request.id) ? Ok : Invalid;
}

Result ReadChunk(std::istream& file, const Download& request, unsigned size, Json::Value& response) {
    namespace b64 = boost::beast::detail::base64;
    if (file.seekg(0, std::ios::end).tellg() != static_cast<std::streamoff>(size)) return StorageError;
    const auto count = request.offset < size ? std::min(kChunkSize, size - request.offset) : 0u;
    std::string encoded(b64::encoded_size(count), 0);
    if (count) {
        std::string bytes(count, 0);
        if (!file.seekg(request.offset).read(bytes.data(), count)) return StorageError;
        b64::encode(encoded.data(), bytes.data(), count);
    }
    response["file_id"] = request.id;
    response["file_size"] = size;
    response["offset"] = request.offset;
    response["complete"] = request.offset + count >= size;
    response["data"] = std::move(encoded);
    return Ok;
}

Result ParseUpload(const Json::Value& input, bool chunk, Upload& upload) {
    if (!input.isObject() || input.size() != (chunk ? 9 : 6) || !ValidIdentity(input) ||
        !input["file_id"].isString() || !ValidId(input["file_id"].asString()) ||
        input["unique_id"] != input["file_id"] || !input["file_name"].isString() ||
        !ValidName(input["file_name"].asString())) return Invalid;
    const auto& size = input["file_size"];
    if (!Integer(size) || !size.isUInt64() || !size.asUInt64()) return Invalid;
    if (size.asUInt64() > kMaxSize) return TooLarge;
    upload = {input["file_id"].asString(), input["file_name"].asString(),
              input["uid"].asInt(), size.asUInt(), 0, {}};
    if (!chunk) return Ok;
    const auto& offset = input["offset"];
    if (!Integer(offset) || !offset.isUInt() || offset.asUInt() > upload.size ||
        input["category"] != "file" || !input["data"].isString()) return Invalid;
    upload.offset = offset.asUInt();
    const auto decoded = DecodeBase64(input["data"].asString(), kChunkSize, upload.bytes);
    if (decoded != Ok) return decoded;
    return upload.bytes.size() > upload.size - upload.offset ? TooLarge : Ok;
}
}
