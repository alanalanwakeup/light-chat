#include "Access.h"
#include "Auth.h"
#include <boost/locale/utf.hpp>

namespace lightchat {

std::string FriendRemark(const std::string& input) {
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
    // 历史请求的旧协议可省略 uid。其他请求必须包含各自的身份字段。
    for (auto key : {"uid", "fromuid"}) {
        if (body.isMember(key) && (!integer(key) || body[key].asInt() != uid)) return denied;
    }
    const char* actor = message == ID_TEXT_CHAT_MSG_REQ || message == ID_HEART_BEAT_REQ
        ? "fromuid" : "uid";
    if (message != ID_LOAD_CHAT_MSG_REQ && !body.isMember(actor)) return denied;

    switch (message) {
    case ID_HEART_BEAT_REQ:
        return Success;
    case ID_LOAD_CHAT_THREAD_REQ:
        return cursor("thread_id") ? Success : Error_Json;
    case ID_CREATE_PRIVATE_CHAT_REQ:
        return positive("other_id") && body["other_id"].asInt() != uid ? Success : UidInvalid;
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
