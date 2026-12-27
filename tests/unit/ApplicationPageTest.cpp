#include "ApplicationPage.h"
#include "TcpFrame.h"
#include "const.h"

#include <gtest/gtest.h>
#include <sstream>

namespace {
using namespace lightchat;

ApplicationRows Samples(int count, std::int64_t first = 51) {
    ApplicationRows rows;
    for (int i = 0; i < count; ++i) {
        rows.push_back(std::make_shared<ApplyInfo>(20 + i, "姓名", "验证", "", "sample", 2, i % 2, first + i));
    }
    return rows;
}

Json::Value Page(const ApplicationRows* rows, const Json::Value* login = nullptr) {
    auto bytes = EncodeApplications(10, 50, rows, login);
    EXPECT_LE(bytes.size(), frame::kMaxBodySize);
    Json::Value body;
    std::istringstream(bytes) >> body;
    return body;
}

TEST(ApplicationPage, EmptyAndExactPageKeepTheCorrectCursor) {
    auto rows = Samples(0);
    auto page = Page(&rows);
    EXPECT_FALSE(page["apply_more"].asBool());
    EXPECT_EQ("50", page["apply_cursor"].asString());
    rows = Samples(10);
    page = Page(&rows);
    EXPECT_FALSE(page["apply_more"].asBool());
    EXPECT_EQ("60", page["apply_cursor"].asString());
    ASSERT_EQ(10u, page["apply_list"].size());
    EXPECT_EQ(1, page["apply_list"][1]["status"].asInt());
    EXPECT_EQ("验证", page["apply_list"][1]["desc"].asString());
}

TEST(ApplicationPage, LoginUsesLookaheadAndPreservesBigintPrecision) {
    auto rows = Samples(11, 9007199254740992LL);
    Json::Value login;
    login["name"] = "Ten";
    auto page = Page(&rows, &login);
    EXPECT_EQ("Ten", page["name"].asString());
    EXPECT_EQ("9007199254741001", page["apply_cursor"].asString());
    EXPECT_TRUE(page["apply_more"].asBool());
    EXPECT_EQ(10u, page["apply_list"].size());
}

TEST(ApplicationPage, FitsCompleteRowsAndCanDeferTheWholeLoginPage) {
    auto rows = Samples(2);
    for (auto& row : rows) row->_desc.assign(9000, '"');
    auto page = Page(&rows);
    EXPECT_EQ("51", page["apply_cursor"].asString());
    EXPECT_TRUE(page["apply_more"].asBool());
    EXPECT_EQ(1u, page["apply_list"].size());
    Json::Value login;
    login["desc"] = std::string(18000, 'a');
    page = Page(&rows, &login);
    EXPECT_EQ("50", page["apply_cursor"].asString());
    EXPECT_TRUE(page["apply_more"].asBool());
    EXPECT_FALSE(page.isMember("apply_list"));
    rows[0]->_desc.assign(frame::kMaxBodySize, 'a');
    EXPECT_EQ(LOAD_CHAT_FAILED, Page(&rows)["error"].asInt());
}

TEST(ApplicationPage, FailedQueryDoesNotTurnIntoEmptySuccess) {
    Json::Value login;
    login["name"] = "Ten";
    auto page = Page(nullptr, &login);
    EXPECT_EQ(Success, page["error"].asInt());
    EXPECT_EQ(LOAD_CHAT_FAILED, page["apply_error"].asInt());
    EXPECT_EQ(LOAD_CHAT_FAILED, Page(nullptr)["error"].asInt());
}

}  // namespace
