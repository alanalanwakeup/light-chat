#include "UploadStore.h"
#include "FileAuth.h"
#include <cstdio>
#include <filesystem>
#include <fstream>

namespace lightchat::file {
namespace {
namespace fs = std::filesystem;

// 同一个私有目录由一个 FileServer 使用。单线程事件循环内从检查到改名不交出执行权。
struct Paths {
    explicit Paths(const std::string& id)
        : meta("uploads/" + id + ".meta.json"), part("uploads/" + id + ".part"),
          final("uploads/" + id + ".bin") {}
    const std::string meta, part, final;
};

Result CheckMetadata(const Paths& paths, const Json::Value& meta) {
    auto size = fs::file_size(paths.meta);
    if (!size || size > 4096) return StorageError;
    std::string text(size, 0);
    Json::Value saved;
    if (!std::ifstream(paths.meta, std::ios::binary).read(text.data(), size) ||
        !ParseObject(text, saved)) return StorageError;
    if (saved["uid"] != meta["uid"]) return NotFound;
    if (saved["file_name"] != meta["file_name"] || saved["file_size"] != meta["file_size"])
        return Invalid;
    return Ok;
}

Result Bind(const Paths& paths, const Upload& upload, bool chunk) {
    Json::Value meta;
    meta["uid"] = upload.uid;
    meta["file_name"] = upload.name;
    meta["file_size"] = static_cast<int>(upload.size);
    if (fs::exists(paths.meta)) {
        return CheckMetadata(paths, meta);
    }
    // 不能认领丢失归属记录的文件，也不能跳过初始化直接写块。
    if (chunk || fs::exists(paths.part) || fs::exists(paths.final)) return NotFound;
    const auto text = meta.toStyledString();
    auto* file = std::fopen(paths.meta.c_str(), "wbx");
    if (!file) return StorageError;
    auto written = std::fwrite(text.data(), 1, text.size(), file);
    if (std::fclose(file) != 0 || written != text.size()) {
        std::remove(paths.meta.c_str());
        return StorageError;
    }
    return Ok;
}

Result Save(const Paths& paths, const Upload& upload, bool chunk, Json::Value& response) {
    const bool finalized = fs::exists(paths.final);
    const bool partial = fs::exists(paths.part);
    auto offset = finalized ? fs::file_size(paths.final) : partial ? fs::file_size(paths.part) : 0;
    if (offset > upload.size || (finalized && (partial || offset != upload.size))) return StorageError;
    if (chunk && upload.offset != offset) {
        response["offset"] = static_cast<unsigned>(offset);
        return OffsetConflict;
    }
    if (chunk) {
        auto* file = std::fopen(paths.part.c_str(), partial ? "ab" : "wbx");
        if (!file) return StorageError;
        const auto written = std::fwrite(upload.bytes.data(), 1, upload.bytes.size(), file);
        if (std::fclose(file) != 0 || written != upload.bytes.size()) {
            fs::resize_file(paths.part, offset);
            return StorageError;
        }
        offset += written;
    }
    // 末块写入和改名之间若中断，下一次初始化也会先完成改名再确认成功。
    if (!finalized && offset == upload.size) fs::rename(paths.part, paths.final);
    response["unique_id"] = upload.id;
    response["file_id"] = upload.id;
    response["file_name"] = upload.name;
    response["file_size"] = upload.size;
    response["offset"] = static_cast<unsigned>(offset);
    response["complete"] = offset == upload.size;
    return Ok;
}

bool RegisterCompletion(RedisConPool& redis, const Upload& upload) {
    auto db = Borrow(redis);
    if (!db) return false;
    const auto key = CompletionKey(upload.id);
    const auto value = Completion(upload.uid, upload.name, upload.size);
    Reply saved(static_cast<redisReply*>(redisCommand(db.get(), "SET %s %b NX",
        key.c_str(), value.data(), value.size())), freeReplyObject);
    if (!saved) return false;
    if (saved->type == REDIS_REPLY_STATUS) return true;
    if (saved->type != REDIS_REPLY_NIL) return false;
    Reply existing(static_cast<redisReply*>(redisCommand(db.get(), "GET %s", key.c_str())), freeReplyObject);
    return existing && existing->type == REDIS_REPLY_STRING &&
        std::string_view(existing->str, existing->len) == value;
}
}

Result ReadUpload(const Download& request, int sender, const Description& file, Json::Value& response) {
    const Paths paths(request.id);
    try {
        if (!fs::exists(paths.meta)) return NotFound;
        Json::Value meta;
        meta["uid"] = sender;
        meta["file_name"] = file.name;
        meta["file_size"] = static_cast<int>(file.size);
        const auto match = CheckMetadata(paths, meta);
        if (match != Ok) return match == Invalid ? NotFound : match;
        std::ifstream input(paths.final, std::ios::binary);
        if (!input) return NotFound;
        return ReadChunk(input, request, file.size, response);
    } catch (const fs::filesystem_error&) {
        return StorageError;
    } catch (const Json::Exception&) {
        return StorageError;
    }
}

Result StoreUpload(RedisConPool& redis, const std::string& body, bool chunk, Json::Value& response) {
    if (body.size() > 32 * 1024) return TooLarge;
    Json::Value input;
    if (!ParseObject(body, input)) return Invalid;
    Upload upload;
    const auto parsed = ParseUpload(input, chunk, upload);
    if (parsed != Ok) return parsed;
    const auto access = CheckTicket(Borrow(redis).get(), upload.uid, input["token"].asString());
    if (access != Ok) return access;
    const Paths paths(upload.id);
    try {
        const auto bound = Bind(paths, upload, chunk);
        if (bound != Ok) return bound;
        auto result = Save(paths, upload, chunk, response);
        // 改名后才登记。若登记失败，客户端重新初始化可补登记，无需再传末块。
        if (result == Ok && response["complete"].asBool() && !RegisterCompletion(redis, upload)) {
            response.clear();
            return StorageError;
        }
        return result;
    } catch (const fs::filesystem_error&) {
        return StorageError;
    } catch (const Json::Exception&) {
        return StorageError;
    }
}
}
