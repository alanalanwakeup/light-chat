#include "HistoryPage.h"
#include "FileMessage.h"
#include "TcpFrame.h"
#include "const.h"

#include <gtest/gtest.h>
#include <json/json.h>
#include <sstream>

namespace {

ChatMessage Sample(int id, int sender = 7) {
    return {id, 9, sender, sender == 7 ? 8 : 7, "m1", "好", "2000-01-01 00:00:00", 2};
}

Json::Value History(const PageResult* page) {
    const auto bytes = lightchat::EncodeHistory(9, 7, page);
    EXPECT_LE(bytes.size(), lightchat::frame::kMaxBodySize);
    Json::Value body;
    std::istringstream(bytes) >> body;
    return body;
}

TEST(HistoryPage, EmptyKeepsRequestedCursor) {
    const PageResult empty{{}, false, 40};
    auto body = History(&empty);
    EXPECT_EQ(Success, body["error"].asInt());
    EXPECT_FALSE(body.isMember("chat_datas"));
    EXPECT_EQ(40, body["last_message_id"].asInt());
    EXPECT_FALSE(body["load_more"].asBool());
}

TEST(HistoryPage, PreservesLegacyFieldsAndOnlyReturnsOwnClientId) {
    PageResult page{{Sample(41), Sample(42, 8), Sample(43)}, true, 43};
    page.messages.back().unique_id.clear();
    auto body = History(&page);
    EXPECT_EQ(9, body["thread_id"].asInt());
    EXPECT_EQ(43, body["last_message_id"].asInt());
    EXPECT_TRUE(body["load_more"].asBool());
    const auto& rows = body["chat_datas"];
    ASSERT_EQ(3u, rows.size());
    EXPECT_EQ(41, rows[0]["msg_id"].asInt());
    EXPECT_EQ("好", rows[0]["msg_content"].asString());
    EXPECT_EQ(0, rows[0]["unique_id"].asInt());
    EXPECT_EQ("m1", rows[0]["client_id"].asString());
    EXPECT_FALSE(rows[1].isMember("client_id"));
    EXPECT_FALSE(rows[2].isMember("client_id"));
}

const std::string fileId = "11111111-2222-4333-8444-555555555555";
const std::string fileContent = R"({"file_id":"11111111-2222-4333-8444-555555555555","file_name":"记录.bin","file_size":16387,"msg_type":"file"})";

Json::Value Threads(const lightchat::ThreadRows& rows) {
    const auto bytes = lightchat::EncodeThreads(7, &rows, true, rows.back()->_thread_id);
    EXPECT_LE(bytes.size(), lightchat::frame::kMaxBodySize);
    Json::Value body;
    std::istringstream(bytes) >> body;
    return body;
}

std::shared_ptr<ChatThreadInfo> Thread(int id, std::string content, std::string key = "") {
    return std::make_shared<ChatThreadInfo>(ChatThreadInfo{
        id, "private", 7, id + 1, 1, 42, key, content, "2000-01-01 09:20:00"});
}

TEST(ThreadPage, EmptyAndFailedQueriesKeepLegacyFields) {
    lightchat::ThreadRows empty;
    Json::Value body;
    std::istringstream(lightchat::EncodeThreads(7, &empty, false, 9)) >> body;
    EXPECT_EQ(7, body["uid"].asInt());
    EXPECT_EQ(Success, body["error"].asInt());
    EXPECT_EQ(9, body["next_last_id"].asInt());
    EXPECT_FALSE(body["load_more"].asBool());
    EXPECT_FALSE(body.isMember("threads"));
    std::istringstream(lightchat::EncodeThreads(7, nullptr, false, 9)) >> body;
    EXPECT_EQ(UidInvalid, body["error"].asInt());
    EXPECT_FALSE(body.isMember("threads"));
}

TEST(ThreadPage, PreviewOnlyIncludesTextOrVerifiedFileNameAndTime) {
    auto empty = Thread(13, "忽略");
    empty->_latest_message_id = empty->_unread_count = 0;
    const auto body = Threads({Thread(9, "好 🌙"), Thread(10, fileContent, fileId),
                               Thread(12, fileContent), empty});
    ASSERT_EQ(4u, body["threads"].size());
    EXPECT_TRUE(body["load_more"].asBool());
    EXPECT_EQ(13, body["next_last_id"].asInt());
    const auto& rows = body["threads"];
    EXPECT_EQ(42, rows[0]["latest_message_id"].asInt());
    EXPECT_EQ(1, rows[0]["unread_count"].asInt());
    EXPECT_EQ("好 🌙", rows[0]["preview"]["text"].asString());
    EXPECT_EQ("2000-01-01 09:20:00", rows[0]["preview"]["chat_time"].asString());
    EXPECT_EQ("记录.bin", rows[1]["preview"]["file_name"].asString());
    EXPECT_EQ(2u, rows[1]["preview"].size());
    EXPECT_EQ(fileContent, rows[2]["preview"]["text"].asString());
    EXPECT_FALSE(rows[3].isMember("preview"));
}

TEST(ThreadPage, KeepsWholeUtf8CharactersAndFitsTenWorstCaseEscapedRows) {
    const std::string prefix(380, 'a');
    const auto body = Threads({Thread(9, prefix + "🌙"), Thread(10, prefix + "🌙好"),
                               Thread(11, prefix + "a🌙")});
    const auto& rows = body["threads"];
    EXPECT_EQ(prefix + "🌙", rows[0]["preview"]["text"].asString());
    EXPECT_EQ(prefix + "🌙…", rows[1]["preview"]["text"].asString());
    EXPECT_EQ(prefix + "a…", rows[2]["preview"]["text"].asString());

    lightchat::ThreadRows page;
    for (int i = 0; i < lightchat::kThreadsPerPage; ++i)
        page.push_back(Thread(9 + i, std::string(5000, '\x01')));
    const auto full = Threads(page);
    EXPECT_EQ(10u, full["threads"].size());
    EXPECT_EQ(std::string(384, '\x01') + "…", full["threads"][9]["preview"]["text"].asString());
}

TEST(FileMessage, QtFileAndPastedDescriptionAreDistinct) {
    using namespace lightchat::file;
    Description description;
    ASSERT_EQ(Kind::File, Inspect(fileId, fileContent, description));
    EXPECT_EQ("记录.bin", description.name);
    EXPECT_EQ(16387u, description.size);
    EXPECT_EQ(Kind::Text, Inspect(std::string(32, 'a'), fileContent, description));
    EXPECT_EQ(Kind::Text, Inspect(fileId, "先看", description));
    EXPECT_EQ(Kind::Text, Inspect(fileId, R"({"msg_type":"text"})", description));
    EXPECT_EQ(Kind::Invalid, Inspect("21111111-2222-4333-8444-555555555555", fileContent, description));
    EXPECT_NE(Completion(7, description.name, description.size), Completion(8, description.name, description.size));
}

TEST(FileMessage, RejectsIncorrectFileMetadata) {
    using namespace lightchat::file;
    Description file;
    Json::Value body;
    std::istringstream(fileContent) >> body;
    for (auto size : {Json::Value(0), Json::Value(-1), Json::Value("3"), Json::Value(1.5), Json::Value(104857601)}) {
        body["file_size"] = size;
        EXPECT_EQ(Kind::Invalid, Inspect(fileId, body.toStyledString(), file));
    }
    body["file_size"] = 104857600;
    EXPECT_EQ(Kind::File, Inspect(fileId, body.toStyledString(), file));
    body["file_name"] = "../x";
    EXPECT_EQ(Kind::Invalid, Inspect(fileId, body.toStyledString(), file));
    body["file_name"] = "湖面.png";
    body["url"] = "unknown";
    EXPECT_EQ(Kind::Invalid, Inspect(fileId, body.toStyledString(), file));
    EXPECT_EQ(Kind::Invalid, Inspect(fileId, R"({"msg_type":"file"})", file));
}

TEST(HistoryPage, IdentifiesFilesForBothSidesWithoutChangingTextOrClientIds) {
    PageResult page{{Sample(41), Sample(42, 8), Sample(43)}, false, 43};
    for (auto& message : page.messages) message.content = fileContent;
    page.messages[0].unique_id = page.messages[1].unique_id = fileId;
    const auto rows = History(&page)["chat_datas"];
    ASSERT_EQ(3u, rows.size());
    EXPECT_EQ(fileId, rows[0]["file_id"].asString());
    EXPECT_EQ(fileId, rows[0]["client_id"].asString());
    EXPECT_EQ(fileId, rows[1]["file_id"].asString());
    EXPECT_FALSE(rows[1].isMember("client_id"));
    EXPECT_FALSE(rows[2].isMember("file_id"));
    for (const auto& row : rows) EXPECT_EQ(fileContent, row["msg_content"].asString());
}

TEST(HistoryPage, SplitsAfterLastCompleteRowIncludingEscapes) {
    PageResult page{{Sample(41), Sample(46), Sample(51)}, false, 51};
    for (auto& message : page.messages) message.content.assign(6000, '"');
    auto body = History(&page);
    ASSERT_EQ(2u, body["chat_datas"].size());
    EXPECT_EQ(46, body["last_message_id"].asInt());
    EXPECT_TRUE(body["load_more"].asBool());
    EXPECT_EQ(page.messages[1].content, body["chat_datas"][1]["msg_content"].asString());
}

TEST(HistoryPage, RejectsSingleOversizedRowOrDatabaseFailure) {
    PageResult page{{Sample(41)}, false, 41};
    page.messages.front().content.assign(lightchat::frame::kMaxBodySize, 'a');
    EXPECT_EQ(LOAD_CHAT_FAILED, History(&page)["error"].asInt());
    EXPECT_EQ(LOAD_CHAT_FAILED, History(nullptr)["error"].asInt());
}

TEST(FriendApproval, OrdersInitialMessagesAndPreservesWireFormat) {
    FriendApproval result;
    result.peer.uid = 10;
    result.peer.remark = "球友";
    result.thread_id = 12;
    result.last_read_message_id = 40;
    result.SetMessages(8, "你好 🌙", "2000-01-01 00:00:00");
    ASSERT_EQ(2u, result.messages.size());
    EXPECT_EQ(8, result.messages[0].recv_id);
    EXPECT_EQ(10, result.messages[1].recv_id);
    result.messages[0].message_id = 41;
    result.messages[1].message_id = 42;
    Json::Value body;
    std::istringstream(lightchat::EncodeApproval(result)) >> body;
    EXPECT_EQ(12, body["thread_id"].asInt());
    EXPECT_EQ(40, body["last_read_message_id"].asInt());
    EXPECT_EQ("球友", body["remark"].asString());
    const auto& rows = body["chat_datas"];
    ASSERT_EQ(2u, rows.size());
    EXPECT_EQ(10, rows[0]["sender"].asInt());
    EXPECT_EQ("你好 🌙", rows[0]["msg_content"].asString());
    EXPECT_EQ(8, rows[1]["sender"].asInt());
    EXPECT_EQ("We are friends now!", rows[1]["msg_content"].asString());
    for (int i = 0; i < 2; ++i) {
        EXPECT_EQ(41 + i, rows[i]["msg_id"].asInt());
        EXPECT_EQ(12, rows[i]["thread_id"].asInt());
        EXPECT_EQ("2000-01-01 00:00:00", rows[i]["chat_time"].asString());
        EXPECT_EQ(2, rows[i]["status"].asInt());
        EXPECT_EQ(Json::Value(""), rows[i]["unique_id"]);
    }
}

TEST(FriendApproval, NoticeTargetsApplicantAndPreservesOriginalMessages) {
    FriendApproval notice;
    notice.thread_id = 12;
    notice.peer.uid = 8;
    notice.peer.name = "八号";
    notice.peer.remark = "同桌";
    notice.last_read_message_id = 40;
    notice.messages = {{41, 12, 10, 8, "", "你好 🌙", "2000-01-01 00:00:00", 2},
                       {42, 12, 8, 10, "", "We are friends now!", "2000-01-01 00:00:01", 2}};
    Json::Value body;
    std::istringstream(lightchat::EncodeApproval(notice, 10)) >> body;
    EXPECT_FALSE(body.isMember("uid"));
    EXPECT_FALSE(body.isMember("request_remark"));
    EXPECT_EQ(8, body["fromuid"].asInt());
    EXPECT_EQ(10, body["touid"].asInt());
    EXPECT_EQ("同桌", body["remark"].asString());
    EXPECT_EQ(40, body["last_read_message_id"].asInt());
    EXPECT_EQ(10, body["chat_datas"][0]["sender"].asInt());
    EXPECT_EQ(8, body["chat_datas"][1]["sender"].asInt());
    EXPECT_EQ("2000-01-01 00:00:01", body["chat_datas"][1]["chat_time"].asString());
}

TEST(FriendApproval, EmptyLegacyApplicationOnlyAddsConfirmation) {
    FriendApproval result;
    result.peer.uid = 8;
    result.thread_id = 12;
    result.SetMessages(10, "", "2000-01-01 00:00:00");
    ASSERT_EQ(1u, result.messages.size());
    EXPECT_EQ(10, result.messages[0].sender_id);
    EXPECT_EQ(8, result.messages[0].recv_id);
    EXPECT_EQ("We are friends now!", result.messages[0].content);
    EXPECT_TRUE(result.messages[0].unique_id.empty());
}

TEST(FriendApproval, OversizedLegacyFieldsNeverLoseThreadOrSendPartialMessages) {
    FriendApproval result;
    result.peer.uid = 10;
    result.peer.icon.assign(32001, 'a');
    result.thread_id = 12;
    result.SetMessages(8, "申请", "2000-01-01 00:00:00");
    for (bool oversized : {false, true}) {
        if (oversized) result.messages[0].content.assign(16000, '"');
        const auto bytes = lightchat::EncodeApproval(result);
        EXPECT_LE(bytes.size(), lightchat::frame::kMaxBodySize);
        Json::Value body;
        std::istringstream(bytes) >> body;
        EXPECT_EQ(12, body["thread_id"].asInt());
        EXPECT_EQ(Json::Value(""), body["icon"]);
        EXPECT_FALSE(body.isMember("last_read_message_id"));
        if (oversized) EXPECT_FALSE(body.isMember("chat_datas"));
        else EXPECT_EQ(2u, body["chat_datas"].size());
    }
}

}  // namespace
