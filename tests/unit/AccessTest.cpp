#include "Access.h"
#include "Auth.h"
#include "data.h"
#include "ConnectionPool.h"
#include <gtest/gtest.h>
#include <stdexcept>

namespace {
using namespace lightchat;

int PrivatePeer(int thread, int uid) {
    if (thread != 9) return 0;
    if (uid == 7) return 8;
    if (uid == 8) return 7;
    return 0;
}

ErrorCodes Check(int uid, short message, const std::string& data) {
    Json::Value root;
    if (!ParseObject(data, root)) return Error_Json;
    return Authorize(uid, message, root, PrivatePeer);
}

TEST(Access, AvatarRequiresBoundUidAndIssuedIdentifierFormat) {
    const auto* body = R"({"uid":7,"icon":"media://avatar/avatar_0123456789abcdef0123456789abcdef"})";
    EXPECT_EQ(Success, Check(7, 1037, body));
    EXPECT_EQ(UidInvalid, Check(8, 1037, body));
    EXPECT_EQ(UidInvalid, Check(0, 1037, body));
    for (auto icon : {"", "avatar.png", "https://example.invalid/photo", "media://avatar/avatar_short",
                      "media://avatar/avatar_0123456789abcdef0123456789abcde/",
                      "media://avatar/avatar_0123456789abcdef0123456789abcdef0"}) {
        Json::Value fields;
        fields["uid"] = 7;
        fields["icon"] = icon;
        EXPECT_EQ(Error_Json, Authorize(7, 1037, fields, PrivatePeer));
    }
    EXPECT_EQ(Error_Json, Check(7, 1037, R"({"uid":7,"icon":true})"));
}

TEST(Access, ApprovalUsesBoundRecipientAndOnlyTheirOwnRemark) {
    const auto* body = R"({"fromuid":8,"touid":10,"remark":"球友"})";
    EXPECT_EQ(Success, Check(8, 1013, body));
    EXPECT_EQ(UidInvalid, Check(0, 1013, body));
    EXPECT_EQ(UidInvalid, Check(10, 1013, body));
    EXPECT_EQ(UidInvalid, Check(8, 1013, R"({"uid":8,"touid":10,"remark":"a"})"));
    EXPECT_EQ(UidInvalid, Check(8, 1013, R"({"fromuid":8,"touid":8,"remark":"a"})"));
    EXPECT_EQ(UidInvalid, Check(8, 1013, R"({"fromuid":8,"touid":"10","remark":"a"})"));
    EXPECT_EQ(Error_Json, Check(8, 1013, R"({"fromuid":8,"touid":10})"));
    EXPECT_EQ(Error_Json, Check(8, 1013, R"({"fromuid":8,"touid":10,"remark":0})"));
    EXPECT_EQ(Error_Json, Check(8, 1013,
              R"({"fromuid":8,"touid":10,"remark":"a","request_remark":"b"})"));
}

TEST(Access, ApplicationPageRequiresBoundAccountAndDecimalCursor) {
    const auto* request = R"({"uid":10,"apply_cursor":"9007199254740993"})";
    EXPECT_EQ(Success, Check(10, 1047, request));
    EXPECT_EQ(Success, Check(10, 1047, R"({"uid":10,"apply_cursor":"0"})"));
    EXPECT_EQ(UidInvalid, Check(0, 1047, request));
    EXPECT_EQ(UidInvalid, Check(8, 1047, request));
    EXPECT_EQ(UidInvalid, Check(10, 1047, R"({"apply_cursor":"0"})"));
    for (auto body : {R"({"uid":10})", R"({"uid":10,"apply_cursor":10})",
                      R"({"uid":10,"apply_cursor":"-1"})", R"({"uid":10,"apply_cursor":"00"})",
                      R"({"uid":10,"apply_cursor":"1x"})", R"({"uid":10,"apply_cursor":""})",
                      R"({"uid":10,"apply_cursor":"9223372036854775808"})"}) {
        EXPECT_EQ(Error_Json, Check(10, 1047, body));
    }
}

TEST(Access, FriendNoticeOnlyIncludesPendingApplicationAndPublicFields) {
    ApplyInfo info(10, "Ten", "我是 Ten", "", "demoten", 0, 0);
    Json::Value expected;
    ASSERT_TRUE(ParseObject(R"({"error":0,"applyuid":10,"name":"Ten","desc":"我是 Ten",
                               "icon":"","sex":0,"lightchat_id":"demoten"})", expected));
    EXPECT_EQ(FriendNotice(10, 8, info), expected);
    EXPECT_TRUE(FriendNotice(7, 8, info).isNull());
    EXPECT_TRUE(FriendNotice(10, 10, info).isNull());
    EXPECT_TRUE(FriendNotice(10, 0, info).isNull());
    info._status = 1;
    EXPECT_TRUE(FriendNotice(10, 8, info).isNull());
}

TEST(Gateway, RequiresStringFields) {
    Json::Value body;
    ASSERT_TRUE(ParseObject(R"({"email":"test","passwd":"sample"})", body));
    EXPECT_TRUE(ValidLoginFields(body));
    body["passwd"] = 1;
    EXPECT_FALSE(ValidLoginFields(body));
    body.removeMember("email");
    EXPECT_FALSE(ValidLoginFields(body));
}

TEST(Gateway, RequiresNonemptyMatch) {
    EXPECT_TRUE(Matches("sample", "sample"));
    EXPECT_FALSE(Matches("sample", "other"));
    EXPECT_FALSE(Matches("", ""));
}

TEST(Request, RejectsInvalidOrAmbiguousJson) {
    Json::Value root;
    for (const auto* value : {"{", "null", "[]", "{}{}", R"({"uid":7,"uid":8})", R"({"uid":7,})"}) {
        EXPECT_FALSE(ParseObject(value, root));
    }
    EXPECT_FALSE(ParseObject(R"({"data":)" + std::string(40, '[') + "1" + std::string(40, ']') + "}", root));
}

TEST(Login, MissingWrongEmptyAndMatchingToken) {
    EXPECT_EQ(UidInvalid, CheckTicket(false, "test", "test"));
    EXPECT_EQ(TokenInvalid, CheckTicket(true, "other", "test"));
    EXPECT_EQ(TokenInvalid, CheckTicket(true, "", ""));
    EXPECT_EQ(Success, CheckTicket(true, "test", "test"));
}

TEST(Login, RejectsInvalidFieldsBeforeLookup) {
    EXPECT_EQ(Error_Json, Check(0, 1005, R"({"uid":0,"token":"test"})"));
    EXPECT_EQ(Error_Json, Check(0, 1005, R"({"uid":7,"token":[]})"));
    EXPECT_EQ(TokenInvalid, Check(0, 1005, R"({"uid":7,"token":""})"));
}

TEST(Login, BindsOnlyOnce) {
    const auto* login = R"({"uid":7,"token":"test"})";
    EXPECT_EQ(Success, Check(0, 1005, login));
    EXPECT_EQ(UidInvalid, Check(7, 1005, login));
    EXPECT_EQ(UidInvalid, Check(8, 1005, login));
}

TEST(Access, RequiresLoginForEveryAction) {
    for (auto id : {1023, 1025, 1027, 1029, 1037, 1039, 1041, 1043, 1045}) {
        EXPECT_EQ(UidInvalid, Check(0, id, R"({"uid":7,"thread_id":9})"));
    }
    EXPECT_EQ(FriendRelationInvalid, Check(0, 1017, R"({"fromuid":7,"thread_id":9})"));
}

TEST(Access, ProfileOnlyAcceptsEditableFieldsForSelf) {
    EXPECT_EQ(Success, Check(7, 1037, R"({"uid":7,"name":"晨光 🌙"})"));
    EXPECT_EQ(Success, Check(7, 1037, R"({"uid":7,"sex":0})"));
    EXPECT_EQ(Success, Check(7, 1037, R"({"uid":7,"sex":1})"));
    EXPECT_EQ(Success, Check(7, 1037, R"({"uid":7,"name":"新名字","sex":2})"));
    EXPECT_EQ(UidInvalid, Check(7, 1037, R"({"uid":8,"sex":1})"));
    EXPECT_EQ(UidInvalid, Check(7, 1037, R"({"name":"晨光"})"));
    for (auto body : {R"({"uid":7})", R"({"uid":7,"sex":-1})", R"({"uid":7,"sex":3})",
                      R"({"uid":7,"sex":"1"})", R"({"uid":7,"sex":true})", R"({"uid":7,"sex":1.0})",
                      R"({"uid":7,"name":null})", R"({"uid":7,"name":"a","icon":"x"})",
                      R"({"uid":7,"sex":1,"lightchat_id_updated_at":"2000-01-01"})"}) {
        EXPECT_EQ(Error_Json, Check(7, 1037, body));
    }
}

TEST(Access, LightChatIdRequiresEightToTwelveLowercaseLettersOrDigits) {
    EXPECT_EQ(Success, Check(7, 1037, R"({"uid":7,"lightchat_id":"00000008"})"));
    EXPECT_EQ(Success, Check(7, 1037, R"({"uid":7,"name":"七号","sex":0,"lightchat_id":"abcd12345678"})"));
    EXPECT_EQ(UidInvalid, Check(7, 1037, R"({"uid":8,"lightchat_id":"newid007"})"));
    EXPECT_EQ(Error_Json, Check(7, 1037, R"({"uid":7,"lightchat_id":12345678})"));
    for (auto value : {"", "1234567", "1234567890123", "Abcd1234", "abc_1234", "好abcde", " abc12345"}) {
        Json::Value body;
        body["uid"] = 7;
        body["lightchat_id"] = value;
        EXPECT_EQ(Error_Json, Authorize(7, 1037, body, PrivatePeer));
    }
}

TEST(Access, ProfileNameUsesUtf8BytesAfterTrimming) {
    const auto change = [](const std::string& name) {
        Json::Value body;
        body["uid"] = 7;
        body["name"] = name;
        return Authorize(7, 1037, body, PrivatePeer);
    };
    std::string limit;
    for (int i = 0; i < 21; ++i) limit += "好";
    EXPECT_EQ(Success, change("　" + limit + "a "));
    EXPECT_EQ(Success, change(std::string(64, 'x')));
    EXPECT_EQ(Error_Json, change(limit + "aa"));
    EXPECT_EQ(Error_Json, change(" \t　"));
    EXPECT_EQ(Error_Json, change("a\nb"));
    EXPECT_EQ(Error_Json, change(std::string("a\0b", 3)));
    EXPECT_EQ(Error_Json, change("\xff"));
}

TEST(Access, DeleteFriendRequiresOwnUidAndDistinctContact) {
    EXPECT_EQ(Success, Check(7, 1043, R"({"uid":7,"friend_id":11})"));
    EXPECT_EQ(UidInvalid, Check(7, 1043, R"({"uid":8,"friend_id":11})"));
    EXPECT_EQ(UidInvalid, Check(7, 1043, R"({"friend_id":11})"));
    EXPECT_EQ(UidInvalid, Check(7, 1043, R"({"uid":7,"friend_id":7})"));
    EXPECT_EQ(UidInvalid, Check(7, 1043, R"({"uid":7,"friend_id":0})"));
    EXPECT_EQ(UidInvalid, Check(7, 1043, R"({"uid":7,"friend_id":"11"})"));
    EXPECT_EQ(UidInvalid, Check(7, 1043, R"({"uid":7})"));
    EXPECT_EQ(Error_Json, Check(7, 1043, R"({"uid":7,"friend_id":11,"status":1})"));
}

TEST(Access, UsesBoundIdentity) {
    EXPECT_EQ(Success, Check(7, 1023, R"({"fromuid":7})"));
    EXPECT_EQ(Success, Check(7, 1025, R"({"uid":7,"thread_id":0})"));
    EXPECT_EQ(Success, Check(7, 1027, R"({"uid":7,"other_id":8})"));
    EXPECT_EQ(Success, Check(7, 1045, R"({"uid":7,"friend_id":8})"));
    EXPECT_EQ(UidInvalid, Check(7, 1025, R"({"uid":8})"));
    EXPECT_EQ(UidInvalid, Check(7, 1027, R"({"uid":8,"other_id":7})"));
    EXPECT_EQ(UidInvalid, Check(7, 1045, R"({"uid":7,"friend_id":7})"));
    EXPECT_EQ(UidInvalid, Check(7, 1023, R"({"uid":8,"fromuid":7})"));
    EXPECT_EQ(UidInvalid, Check(7, 999, R"({"uid":7})"));
}

TEST(Access, SearchFallbackRequiresWholePositiveUid) {
    EXPECT_EQ(8, SearchFallbackUid("008"));
    EXPECT_EQ(2147483647, SearchFallbackUid("2147483647"));
    for (const auto* key : {"", "0", "-8", "+8", "8abc", "8.0", " 8", "2147483648", "999999999999"}) {
        EXPECT_EQ(0, SearchFallbackUid(key));
    }
}

TEST(Access, SearchUsesBoundSessionAndStringTarget) {
    EXPECT_EQ(Success, Check(7, 1007, R"({"uid":"demoeight"})"));
    EXPECT_EQ(Success, Check(7, 1007, R"({"uid":"00000008"})"));
    EXPECT_EQ(Success, Check(7, 1007, R"({"uid":"7"})"));
    EXPECT_EQ(UidInvalid, Check(0, 1007, R"({"uid":"demoeight"})"));
    EXPECT_EQ(Error_Json, Check(7, 1007, R"({"uid":7})"));
    EXPECT_EQ(Error_Json, Check(7, 1007, R"({})"));
    EXPECT_EQ(Error_Json, Check(7, 1007, R"({"uid":"8","fromuid":8})"));
    EXPECT_EQ(UidInvalid, Check(7, 1007, R"({"uid":""})"));
    EXPECT_EQ(UidInvalid, Check(7, 1007, R"({"uid":"  "})"));
    EXPECT_EQ(UidInvalid, Check(7, 1007, R"({"uid":"000000000000000000008"})"));
}

TEST(Access, ApplicationUsesBoundIdentityAndDistinctTarget) {
    const auto* valid = R"({"uid":10,"touid":8,"applyname":"我是 Ten","remark":"八号"})";
    EXPECT_EQ(Success, Check(10, 1009, valid));
    EXPECT_EQ(UidInvalid, Check(0, 1009, valid));
    EXPECT_EQ(UidInvalid, Check(7, 1009, valid));
    EXPECT_EQ(UidInvalid, Check(8, 1009, R"({"uid":8,"touid":8,"applyname":"a","remark":"b"})"));
    EXPECT_EQ(UidInvalid, Check(7, 1009, R"({"uid":7,"touid":"8","applyname":"a","remark":"b"})"));
    EXPECT_EQ(UidInvalid, Check(7, 1009, R"({"uid":7,"touid":0,"applyname":"a","remark":"b"})"));
    EXPECT_EQ(Error_Json, Check(7, 1009, R"({"uid":7,"touid":8,"remark":"b"})"));
    EXPECT_EQ(Error_Json, Check(7, 1009, R"({"uid":7,"touid":8,"applyname":"a","remark":[]})"));
}

TEST(Access, RemarkRequiresBoundUserAndDistinctFriend) {
    EXPECT_EQ(Success, Check(7, 1041, R"({"uid":7,"friend_id":8,"remark":"同桌"})"));
    EXPECT_EQ(UidInvalid, Check(7, 1041, R"({"uid":8,"friend_id":7,"remark":"同桌"})"));
    EXPECT_EQ(UidInvalid, Check(7, 1041, R"({"uid":7,"friend_id":7,"remark":"同桌"})"));
    EXPECT_EQ(UidInvalid, Check(7, 1041, R"({"uid":7,"friend_id":"8","remark":"同桌"})"));
    EXPECT_EQ(UidInvalid, Check(7, 1041, R"({"friend_id":8,"remark":"同桌"})"));
    EXPECT_EQ(UidInvalid, Check(7, 1041, R"({"uid":7,"remark":"同桌"})"));
    EXPECT_EQ(Error_Json, Check(7, 1041, R"({"uid":7,"friend_id":8,"remark":[]})"));
    EXPECT_EQ(Error_Json, Check(7, 1041, R"({"uid":7,"friend_id":8})"));
}

TEST(Remark, TrimsUnicodeSpacesAndCountsUtf8Bytes) {
    EXPECT_EQ("同桌 🌙", FriendText("　同桌 🌙 \t"));
    std::string limit;
    for (int i = 0; i < 85; ++i) limit += "好";
    EXPECT_EQ(limit, FriendText(" " + limit + "　"));
    EXPECT_TRUE(FriendText(limit + "a").empty());
}

TEST(Remark, RejectsBlankMultilineAndInvalidUtf8) {
    for (const auto* value : {"", "\t　 \n", "A\nB", "A\rB", "\xc0\xaf", "\xf0\x9f"}) {
        EXPECT_TRUE(FriendText(value).empty());
    }
    EXPECT_TRUE(FriendText(std::string("a\0b", 3)).empty());
}

TEST(Access, RejectsNonIntegerIdsAndInvalidCursors) {
    for (const auto* uid : {"null", "7.0", "true", "2147483648", "\"7\"", "{}"}) {
        EXPECT_EQ(UidInvalid, Check(7, 1025, std::string("{\"uid\":") + uid + "}"));
    }
    EXPECT_EQ(Error_Json, Check(7, 1025, R"({"uid":7,"thread_id":-1})"));
    EXPECT_EQ(Error_Json, Check(7, 1029, R"({"thread_id":9,"message_id":[]})"));
    EXPECT_EQ(UidInvalid, Check(7, 1039, R"({"uid":7,"thread_id":9,"last_read_message_id":-1})"));
}

TEST(Access, HistoryUsesMembershipWithOrWithoutUid) {
    const auto* history = R"({"thread_id":9,"message_id":0})";
    EXPECT_EQ(Success, Check(7, 1029, history));
    EXPECT_EQ(Success, Check(8, 1029, history));
    EXPECT_EQ(UidInvalid, Check(10, 1029, history));
    EXPECT_EQ(UidInvalid, Check(7, 1029, R"({"thread_id":99})"));
    EXPECT_EQ(UidInvalid, Check(7, 1029, R"({"thread_id":9,"uid":8})"));
}

TEST(Access, ReadCursorRequiresMembership) {
    EXPECT_EQ(Success, Check(7, 1039, R"({"uid":7,"thread_id":9,"last_read_message_id":0})"));
    EXPECT_EQ(UidInvalid, Check(10, 1039, R"({"uid":10,"thread_id":9,"last_read_message_id":1})"));
    EXPECT_EQ(UidInvalid, Check(8, 1039, R"({"uid":7,"thread_id":9,"last_read_message_id":1})"));
}

TEST(Access, TextRequiresExactPair) {
    const auto* text = R"({"fromuid":7,"touid":8,"thread_id":9,"text_array":[{"content":"test"}]})";
    EXPECT_EQ(Success, Check(7, 1017, text));
    EXPECT_EQ(FriendRelationInvalid, Check(8, 1017, text));
    EXPECT_EQ(FriendRelationInvalid, Check(7, 1017, R"({"fromuid":7,"touid":10,"thread_id":9})"));
    EXPECT_EQ(FriendRelationInvalid, Check(10, 1017, R"({"fromuid":10,"touid":8,"thread_id":9})"));
}

TEST(Access, RejectsInvalidTextBeforeWrite) {
    EXPECT_EQ(Error_Json, Check(7, 1017, R"({"fromuid":7,"touid":8,"thread_id":9,"text_array":[]})"));
    EXPECT_EQ(Error_Json, Check(7, 1017, R"({"fromuid":7,"touid":8,"thread_id":9,"text_array":[{}]})"));
}

TEST(Pool, RestoresSlotOnOpenFailure) {
    ConnectionPool<std::unique_ptr<int>> pool(1);
    auto create = [] { return std::make_unique<int>(42); };
    EXPECT_FALSE(pool.take([] { return nullptr; }));
    EXPECT_THROW(pool.take([]() -> std::unique_ptr<int> { throw std::runtime_error("failed"); }),
                 std::runtime_error);
    auto item = pool.take(create);
    ASSERT_TRUE(item);
    EXPECT_EQ(42, *item);
    EXPECT_FALSE(pool.take(create, std::chrono::milliseconds(0)));
    pool.put(std::move(item));
    EXPECT_TRUE(pool.take([] { return nullptr; }));
}

TEST(Pool, ClosedPoolDoesNotReopen) {
    ConnectionPool<std::unique_ptr<int>> pool(1);
    pool.Close();
    pool.put(std::make_unique<int>(1));
    EXPECT_FALSE(pool.take([] { return std::make_unique<int>(42); }));
}
} // namespace
