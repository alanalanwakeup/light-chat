#include "WebProtocol.h"
#include "Auth.h"
#include "MessageIds.h"

#include <boost/locale/utf.hpp>
#include <charconv>
#include <stdexcept>
#include <utility>

namespace lightchat::web {
namespace {

bool IsRequest(int id) {
    switch (id) {
    case MSG_CHAT_LOGIN:
    case ID_SEARCH_USER_REQ:
    case ID_ADD_FRIEND_REQ:
    case ID_AUTH_FRIEND_REQ:
    case ID_TEXT_CHAT_MSG_REQ:
    case ID_HEART_BEAT_REQ:
    case ID_LOAD_CHAT_THREAD_REQ:
    case ID_CREATE_PRIVATE_CHAT_REQ:
    case ID_LOAD_CHAT_MSG_REQ:
    case ID_UPDATE_USER_PROFILE_REQ:
    case ID_MARK_THREAD_READ_REQ:
    case ID_UPDATE_FRIEND_REMARK_REQ:
    case ID_DELETE_FRIEND_REQ:
    case ID_GET_FRIEND_RELATION_REQ:
    case ID_LOAD_APPLICATIONS_REQ:
        return true;
    default:
        return false;
    }
}

bool ReadObject(const std::string& input, Json::Value& value) {
    // JsonCpp 可以接受字符串里未经验证的字节，WebSocket 文本必须是完整的 UTF-8。
    namespace utf = boost::locale::utf;
    auto cursor = input.begin();
    while (cursor != input.end()) {
        const auto code = utf::utf_traits<char>::decode(cursor, input.end());
        if (code == 0 || code == utf::illegal || code == utf::incomplete) return false;
    }
    return ParseObject(input, value);
}

std::string Compact(const Json::Value& value) {
    Json::StreamWriterBuilder writer;
    writer["indentation"] = "";
    writer["emitUTF8"] = true;
    return Json::writeString(writer, value);
}

}  // namespace

std::optional<std::string> ToTcp(const std::string& message) {
    Json::Value envelope;
    if (message.size() > kMaxWebSize || !ReadObject(message, envelope) ||
        envelope.size() != 2 || !envelope.isMember("id") || !envelope["body"].isObject()) {
        return std::nullopt;
    }
    const auto& id = envelope["id"];
    if ((id.type() != Json::uintValue && id.type() != Json::intValue) ||
        !id.isInt() || !IsRequest(id.asInt())) {
        return std::nullopt;
    }

    return frame::Encode(static_cast<std::uint16_t>(id.asInt()), Compact(envelope["body"]));
}

std::optional<std::string> ToWeb(std::uint16_t id, const std::string& body) {
    // 已注册的应答编号等于请求编号加一，另有四种主动推送。
    if (!IsRequest(id - 1) && id != ID_NOTIFY_ADD_FRIEND_REQ && id != ID_NOTIFY_AUTH_FRIEND_REQ &&
        id != ID_NOTIFY_TEXT_CHAT_MSG_REQ && id != ID_NOTIFY_OFF_LINE_REQ) {
        return std::nullopt;
    }
    Json::Value envelope;
    if (body.size() > frame::kMaxBodySize || !ReadObject(body, envelope["body"])) return std::nullopt;
    // 1011 面向接收人，不带申请人的备注。1015 面向申请人，保留其本人的 remark。
    if (id == ID_NOTIFY_ADD_FRIEND_REQ || id == ID_NOTIFY_AUTH_FRIEND_REQ) {
        envelope["body"].removeMember("request_remark");
    }
    if (id == ID_NOTIFY_ADD_FRIEND_REQ) envelope["body"].removeMember("remark");
    envelope["id"] = id;
    auto message = Compact(envelope);
    if (message.size() > kMaxWebSize) return std::nullopt;
    return message;
}

Routes::Routes(std::string origin) : origin_(std::move(origin)) {
    if (!origin_.empty() && origin_.rfind("http://", 0) != 0 && origin_.rfind("https://", 0) != 0) {
        throw std::invalid_argument("Invalid WebSocket origin");
    }
}

void Routes::Add(const std::string& name, const std::string& host, const std::string& port) {
    static constexpr auto chars = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-";
    boost::system::error_code ec;
    const auto address = boost::asio::ip::make_address(host, ec);
    std::uint16_t number = 0;
    const auto parsed = std::from_chars(port.data(), port.data() + port.size(), number);
    if (name.empty() || name.find_first_not_of(chars) != std::string::npos ||
        ec || address.is_unspecified() || parsed.ec != std::errc{} ||
        parsed.ptr != port.data() + port.size() || number == 0) {
        throw std::invalid_argument("Invalid WebSocket node");
    }
    const Endpoint endpoint(address, number);
    const auto path = "/ws/" + name;
    for (const auto& node : nodes_) {
        if (node.path == path || node.endpoint == endpoint) {
            throw std::invalid_argument("Duplicate WebSocket node");
        }
    }
    nodes_.push_back({path, host, port, endpoint});
}

std::optional<Routes::Endpoint> Routes::Match(const std::string& target,
                                               const std::string& origin) const {
    if (origin.empty() || origin != origin_) return std::nullopt;
    for (const auto& node : nodes_) {
        if (node.path == target) return node.endpoint;
    }
    return std::nullopt;
}

std::string Routes::PathFor(const std::string& host, const std::string& port) const {
    for (const auto& node : nodes_) {
        if (node.host == host && node.port == port) return node.path;
    }
    return {};
}

}  // namespace lightchat::web
