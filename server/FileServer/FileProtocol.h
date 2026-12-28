#pragma once
#include "FileMessage.h"
#include <cstdint>
#include <istream>
#include <string>
#include <string_view>

namespace lightchat::file {
enum Result {
    Ok = 0, Invalid = 1, StorageError = 4, TooLarge = 5, OffsetConflict = 6,
    NotFound = 404, InvalidTicket = 1010
};

Result DecodeBase64(std::string_view text, size_t limit, std::string& bytes);
bool ValidIdentity(const Json::Value& input);

inline constexpr unsigned kChunkSize = 16 * 1024;

struct Download {
    std::string id;
    std::int64_t message;
    unsigned offset;
};

Result ParseDownload(std::string_view query, std::string_view message, Download& request);
Result ReadChunk(std::istream& file, const Download& request, unsigned size, Json::Value& response);

struct Upload {
    std::string id;
    std::string name;
    int uid;
    unsigned size;
    unsigned offset;
    std::string bytes;
};

Result ParseUpload(const Json::Value& input, bool chunk, Upload& upload);
}
