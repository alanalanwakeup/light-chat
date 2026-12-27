#include "HistoryPage.h"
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

}  // namespace
