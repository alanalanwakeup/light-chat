#include "HistoryPage.h"
#include "FileMessage.h"
#include "TcpFrame.h"
#include "const.h"

#include <json/json.h>

namespace lightchat {

namespace {
Json::Value MessageRow(const ChatMessage& chat) {
    Json::Value row;
    row["sender"] = chat.sender_id;
    row["msg_id"] = chat.message_id;
    row["thread_id"] = chat.thread_id;
    row["msg_content"] = chat.content;
    row["chat_time"] = chat.chat_time;
    row["status"] = chat.status;
    return row;
}

std::string Encode(const Json::Value& body) {
    Json::StreamWriterBuilder writer;
    writer["indentation"] = "";
    writer["emitUTF8"] = true;
    return Json::writeString(writer, body);
}
}  // namespace

std::string EncodeApproval(const FriendApproval& result, int applicant) {
    const auto& peer = result.peer;
    Json::Value body;
    body["error"] = ErrorCodes::Success;
    if (applicant) {
        body["fromuid"] = peer.uid;
        body["touid"] = applicant;
    } else {
        body["uid"] = peer.uid;
    }
    body["name"] = peer.name;
    body["lightchat_id"] = peer.lightchat_id;
    body["sex"] = peer.sex;
    body["icon"] = peer.icon;
    body["remark"] = peer.remark;
    body["thread_id"] = result.thread_id;
    if (result.last_read_message_id > 0) body["last_read_message_id"] = result.last_read_message_id;
    for (const auto& message : result.messages) {
        auto row = MessageRow(message);
        row["unique_id"] = "";
        body["chat_datas"].append(row);
    }

    // 旧库的头像和验证消息是 TEXT。保留已提交的会话号，消息只能整组省略。
    auto bytes = Encode(body);
    if (bytes.size() > frame::kMaxBodySize) {
        body["icon"] = "";
        bytes = Encode(body);
    }
    if (bytes.size() > frame::kMaxBodySize) {
        body.removeMember("chat_datas");
        bytes = Encode(body);
    }
    return bytes;
}

std::string EncodeHistory(int thread, int uid, const PageResult* page) {
    Json::Value body;
    body["thread_id"] = thread;
    body["error"] = ErrorCodes::LOAD_CHAT_FAILED;
    const auto error = Encode(body);
    if (!page) return error;

    body["error"] = ErrorCodes::Success;
    body["last_message_id"] = page->next_cursor;
    body["load_more"] = page->load_more;
    for (const auto& chat : page->messages) {
        auto row = MessageRow(chat);
        row["unique_id"] = 0;
        file::MarkFile(row, chat.unique_id, chat.content);
        // 旧客户端仍读取数字 0。仅向发送方补充原请求标识，供迟到的 ACK 和历史合并。
        if (chat.sender_id == uid && !chat.unique_id.empty()) row["client_id"] = chat.unique_id;
        body["chat_datas"].append(row);
    }

    // 一页最多十条。按最终 JSON 大小判断，转义字符也计算在内。
    auto bytes = Encode(body);
    while (bytes.size() > frame::kMaxBodySize) {
        auto& rows = body["chat_datas"];
        if (rows.size() <= 1) return error;
        rows.resize(rows.size() - 1);
        body["last_message_id"] = rows[rows.size() - 1]["msg_id"];
        body["load_more"] = true;
        bytes = Encode(body);
    }
    return bytes;
}

}  // namespace lightchat
