#include "HistoryPage.h"
#include "TcpFrame.h"
#include "const.h"

#include <json/json.h>

namespace lightchat {

std::string EncodeHistory(int thread, int uid, const PageResult* page) {
    Json::StreamWriterBuilder writer;
    writer["indentation"] = "";
    writer["emitUTF8"] = true;
    Json::Value body;
    body["thread_id"] = thread;
    body["error"] = ErrorCodes::LOAD_CHAT_FAILED;
    const auto error = Json::writeString(writer, body);
    if (!page) return error;

    body["error"] = ErrorCodes::Success;
    body["last_message_id"] = page->next_cursor;
    body["load_more"] = page->load_more;
    for (const auto& chat : page->messages) {
        Json::Value row;
        row["sender"] = chat.sender_id;
        row["msg_id"] = chat.message_id;
        row["thread_id"] = chat.thread_id;
        row["unique_id"] = 0;
        row["msg_content"] = chat.content;
        row["chat_time"] = chat.chat_time;
        row["status"] = chat.status;
        body["chat_datas"].append(row);
    }

    // 一页最多十条。按最终 JSON 大小判断，转义字符也计算在内。
    auto bytes = Json::writeString(writer, body);
    while (bytes.size() > frame::kMaxBodySize) {
        auto& rows = body["chat_datas"];
        if (rows.size() <= 1) return error;
        rows.resize(rows.size() - 1);
        body["last_message_id"] = rows[rows.size() - 1]["msg_id"];
        body["load_more"] = true;
        bytes = Json::writeString(writer, body);
    }
    return bytes;
}

}  // namespace lightchat
