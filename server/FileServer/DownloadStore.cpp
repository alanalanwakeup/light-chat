#include "DownloadStore.h"
#include "FileAuth.h"
#include "MySqlPool.h"
#include "UploadStore.h"

namespace lightchat::file {
namespace {
// 与私聊历史一致，接收方删除好友后隐藏记录，发送方单删不影响接收方。
// 按消息主键定位，文件编号本身不能证明收件人和上传者。
Result ReceivedFile(MySqlPool& mysql, int uid, const Download& request, int& sender, Description& file) {
    auto db = mysql.getConnection();
    if (!db) return StorageError;
    Result result = NotFound;
    try {
        std::unique_ptr<sql::PreparedStatement> query(db->prepareStatement(
            "SELECT m.sender_id,m.unique_id,m.content FROM chat_message m "
            "JOIN private_chat p ON p.thread_id=m.thread_id "
            "AND ((p.user1_id=m.sender_id AND p.user2_id=m.recv_id) "
            "OR (p.user2_id=m.sender_id AND p.user1_id=m.recv_id)) "
            "JOIN friend f ON f.self_id=m.recv_id AND f.friend_id=m.sender_id AND f.status=1 "
            "WHERE m.message_id=? AND m.recv_id=?"));
        query->setInt64(1, request.message);
        query->setInt(2, uid);
        std::unique_ptr<sql::ResultSet> row(query->executeQuery());
        if (row->next() && row->getString("unique_id") == request.id &&
            Inspect(request.id, row->getString("content"), file) == Kind::File) {
            sender = row->getInt("sender_id");
            result = Ok;
        }
    } catch (const sql::SQLException&) {
        result = StorageError;
    }
    mysql.returnConnection(std::move(db));
    return result;
}
}

Result DownloadChunk(RedisConPool& redis, MySqlPool& mysql, int uid, const std::string& token,
                     const Download& request, Json::Value& response) {
    if (!uid || token.empty() || token.size() > 128) return InvalidTicket;
    const auto access = CheckTicket(Borrow(redis).get(), uid, token);
    if (access != Ok) return access;
    int sender = 0;
    Description file;
    const auto allowed = ReceivedFile(mysql, uid, request, sender, file);
    if (allowed != Ok) return allowed;
    return ReadUpload(request, sender, file, response);
}
}
