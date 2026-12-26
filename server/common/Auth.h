#pragma once
#include <json/json.h>
#include <memory>
#include <string>

namespace lightchat {

inline bool ParseObject(const std::string& body, Json::Value& root) {
    Json::CharReaderBuilder builder;
    builder["allowComments"] = false;
    builder["allowTrailingCommas"] = false;
    builder["rejectDupKeys"] = true;
    builder["failIfExtra"] = true;
    builder["stackLimit"] = 32;
    try {
        std::unique_ptr<Json::CharReader> reader(builder.newCharReader());
        return reader->parse(body.data(), body.data() + body.size(), &root, nullptr)
            && root.isObject();
    } catch (const Json::Exception&) {
        return false;
    }
}

inline bool ValidLoginFields(const Json::Value& root) {
    return root.isObject() && root["email"].isString() && root["passwd"].isString();
}

inline bool Matches(const std::string& supplied, const std::string& stored) {
    return !supplied.empty() && supplied == stored;
}

} // namespace lightchat
