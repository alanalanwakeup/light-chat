#include "Access.h"
#include "Auth.h"
#include "data.h"
#include <boost/locale/utf.hpp>
#include <charconv>

namespace lightchat {

Json::Value FriendNotice(int from, int to, const ApplyInfo& info) {
    if (from <= 0 || to <= 0 || from == to || info._uid != from || info._status != 0) return {};
    Json::Value notice;
    notice["error"] = Success;
    notice["applyuid"] = from;
    notice["name"] = info._name;
    notice["desc"] = info._desc;
    notice["icon"] = info._icon;
    notice["sex"] = info._sex;
    notice["lightchat_id"] = info._lightchat_id;
    return notice;
}

std::string FriendText(const std::string& input) {
    namespace utf = boost::locale::utf;
    // 与浏览器的 trim 对齐，使用解码后的码点判断空白，按原 UTF-8 字节计长。
    const auto space = [](auto ch) {
        return (ch >= 9 && ch <= 13) || ch == 32 || ch == 0xa0 || ch == 0x1680 ||
            (ch >= 0x2000 && ch <= 0x200a) || ch == 0x2028 || ch == 0x2029 ||
            ch == 0x202f || ch == 0x205f || ch == 0x3000 || ch == 0xfeff;
    };
    auto first = input.end(), last = input.end();
    for (auto it = input.begin(); it != input.end();) {
        const auto start = it;
        const auto ch = utf::utf_traits<char>::decode(it, input.end());
        if (!ch || ch == utf::illegal || ch == utf::incomplete) return {};
        if (!space(ch)) {
            if (first == input.end()) first = start;
            last = it;
        }
    }
    if (last - first > 255) return {};
    std::string value(first, last);
    return value.find_first_of("\r\n") == std::string::npos ? value : std::string{};
}

std::string ProfileName(const std::string& input) {
    auto name = FriendText(input);
    return name.size() <= 64 ? name : std::string{};
}

std::int64_t ApplicationCursor(const Json::Value& field) {
    if (!field.isString()) return -1;
    const auto text = field.asString();
    if (text.empty() || text.size() > 19 || text[0] == '-' || (text.size() > 1 && text[0] == '0')) return -1;
    std::int64_t cursor = 0;
    const auto end = text.data() + text.size();
    const auto result = std::from_chars(text.data(), end, cursor);
    return result.ec == std::errc{} && result.ptr == end ? cursor : -1;
}

int SearchFallbackUid(const std::string& key) {
    int id = 0;
    const auto end = key.data() + key.size();
    const auto result = std::from_chars(key.data(), end, id);
    return result.ec == std::errc{} && result.ptr == end && id > 0 ? id : 0;
}

ErrorCodes CheckTicket(bool found, const std::string& supplied, const std::string& stored) {
    if (!found) return UidInvalid;
    return Matches(supplied, stored) ? Success : TokenInvalid;
}

ErrorCodes Authorize(int uid, short message, const Json::Value& body, const FindPeer& peer) {
    if (!body.isObject()) return Error_Json;
    const auto integer = [&](const char* key) {
        const auto& field = body[key];
        return (field.type() == Json::intValue || field.type() == Json::uintValue) && field.isInt();
    };
    const auto positive = [&](const char* key) {
        return integer(key) && body[key].asInt() > 0;
    };
    const auto cursor = [&](const char* key) {
        return !body.isMember(key) || (integer(key) && body[key].asInt() >= 0);
    };
    if (message == MSG_CHAT_LOGIN) {
        if (uid != 0) return UidInvalid;
        if (!positive("uid") || !body["token"].isString()) return Error_Json;
        return body["token"].asString().empty() ? TokenInvalid : Success;
    }
    const auto denied = message == ID_TEXT_CHAT_MSG_REQ ? FriendRelationInvalid : UidInvalid;
    if (uid <= 0) return denied;
    // 旧版 1007 的 uid 是待查的字符串，查询人只取自已登录的连接。
    if (message == ID_SEARCH_USER_REQ) {
        if (body.size() != 1 || !body["uid"].isString()) return Error_Json;
        const auto key = body["uid"].asString();
        if (key.empty() || key.size() > 20 ||
            key.find_first_not_of("0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ")
                != std::string::npos) return UidInvalid;
        return Success;
    }
    // 历史请求的旧协议可省略 uid。其他请求必须包含各自的身份字段。
    for (auto key : {"uid", "fromuid"}) {
        if (body.isMember(key) && (!integer(key) || body[key].asInt() != uid)) return denied;
    }
    const char* actor = message == ID_TEXT_CHAT_MSG_REQ || message == ID_HEART_BEAT_REQ || message == ID_AUTH_FRIEND_REQ
        ? "fromuid" : "uid";
    if (message != ID_LOAD_CHAT_MSG_REQ && !body.isMember(actor)) return denied;

    switch (message) {
    case ID_LOAD_APPLICATIONS_REQ:
        return ApplicationCursor(body["apply_cursor"]) >= 0 ? Success : Error_Json;
    case ID_AUTH_FRIEND_REQ:
        if (!positive("touid") || body["touid"].asInt() == uid) return UidInvalid;
        return body.size() == 3 && body["remark"].isString() ? Success : Error_Json;
    case ID_ADD_FRIEND_REQ:
        if (!positive("touid") || body["touid"].asInt() == uid) return UidInvalid;
        return body["applyname"].isString() && body["remark"].isString() ? Success : Error_Json;
    case ID_HEART_BEAT_REQ:
        return Success;
    case ID_LOAD_CHAT_THREAD_REQ:
        return cursor("thread_id") ? Success : Error_Json;
    case ID_CREATE_PRIVATE_CHAT_REQ:
        return positive("other_id") && body["other_id"].asInt() != uid ? Success : UidInvalid;
    case ID_UPDATE_USER_PROFILE_REQ: {
        const bool name = body.isMember("name");
        const bool sex = body.isMember("sex");
        const bool id = body.isMember("lightchat_id");
        if ((!name && !sex && !id) || body.size() != 1u + name + sex + id) return Error_Json;
        if (id) {
            if (!body["lightchat_id"].isString()) return Error_Json;
            const auto value = body["lightchat_id"].asString();
            if (value.size() < 8 || value.size() > 12 ||
                value.find_first_not_of("abcdefghijklmnopqrstuvwxyz0123456789") != std::string::npos) return Error_Json;
        }
        if (name && (!body["name"].isString() || ProfileName(body["name"].asString()).empty())) return Error_Json;
        if (sex && (!integer("sex") || body["sex"].asInt() < 0 || body["sex"].asInt() > 2)) return Error_Json;
        return Success;
    }
    case ID_DELETE_FRIEND_REQ:
        if (!positive("friend_id") || body["friend_id"].asInt() == uid) return UidInvalid;
        return body.size() == 2 ? Success : Error_Json;
    case ID_UPDATE_FRIEND_REMARK_REQ:
        if (!body["remark"].isString()) return Error_Json;
        [[fallthrough]];
    case ID_GET_FRIEND_RELATION_REQ:
        return positive("friend_id") && body["friend_id"].asInt() != uid ? Success : UidInvalid;
    case ID_LOAD_CHAT_MSG_REQ:
    case ID_MARK_THREAD_READ_REQ:
        if (message == ID_LOAD_CHAT_MSG_REQ && !cursor("message_id")) return Error_Json;
        if (message == ID_MARK_THREAD_READ_REQ &&
            (!body.isMember("last_read_message_id") || !cursor("last_read_message_id"))) return UidInvalid;
        return positive("thread_id") && peer(body["thread_id"].asInt(), uid) > 0 ? Success : UidInvalid;
    case ID_TEXT_CHAT_MSG_REQ:
        if (!positive("thread_id") || !positive("touid") || body["touid"].asInt() == uid ||
            peer(body["thread_id"].asInt(), uid) != body["touid"].asInt()) return denied;
        if (!body["text_array"].isArray() || body["text_array"].empty()) return Error_Json;
        for (const auto& text : body["text_array"]) {
            if (!text.isObject() || !text["content"].isString() ||
                (text.isMember("unique_id") && !text["unique_id"].isString())) return Error_Json;
        }
        return Success;
    default:
        return UidInvalid;
    }
}

} // namespace lightchat
