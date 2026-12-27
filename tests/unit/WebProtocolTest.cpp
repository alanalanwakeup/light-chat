#include "WebProtocol.h"
#include "Auth.h"
#include "TcpFrame.h"

#include <gtest/gtest.h>
#include <stdexcept>

namespace {
using namespace lightchat::web;
using lightchat::frame::kMaxBodySize;

TEST(WebProtocol, MatchesLegacyUtf8FrameAndHeartbeat) {
    // tests/fixtures/tcp_frames.json 的固定输入和预期字节。
    EXPECT_EQ(ToTcp(R"({"id":1017,"body":{"content":"好"}})"),
              std::string("\x03\xf9\x00\x11", 4) + R"({"content":"好"})");
    EXPECT_EQ(ToTcp(R"({"body": { "fromuid" : 7 }, "id":1023})"),
              std::string("\x03\xff\x00\x0d", 4) + R"({"fromuid":7})");
}

TEST(WebProtocol, RejectsInvalidEnvelopes) {
    for (auto input : {"", "{", "[]", "{}",
                       R"({"body":{}})", R"({"id":1005})",
                       R"({"id":1005,"body":[]})", R"({"id":1005,"body":null})",
                       R"({"id":1005,"body":{},"host":"unused"})",
                       R"({"id":1005,"id":1023,"body":{}})",
                       R"({"id":1023,"body":{"a":1,"a":2}})",
                       R"({"id":1023,"body":{}}{})", R"({"id":1023,"body":{},})"}) {
        EXPECT_FALSE(ToTcp(input));
    }
}

TEST(WebProtocol, RejectsInvalidOrWrongDirectionIdsBeforeConversion) {
    for (auto id : {"null", "false", R"("1005")", "1005.0", "1e3", "-1", "0", "1006",
                    "1011", "1014", "1015", "1019", "1031", "31999", "32001", "66541", "4294968301"}) {
        EXPECT_FALSE(ToTcp(std::string("{\"id\":") + id + ",\"body\":{}}"));
    }
}

TEST(WebProtocol, AcceptsRegisteredRequestsAndTheirReplies) {
    for (int id : {1005, 1007, 1009, 1013, 1017, 1023, 1025, 1027, 1029, 1037, 1039, 1041, 1043, 1045, 1047}) {
        EXPECT_TRUE(ToTcp("{\"id\":" + std::to_string(id) + ",\"body\":{}}"));
        EXPECT_TRUE(ToWeb(id + 1, "{}"));
    }
}

TEST(WebProtocol, MapsRepliesAndUnsolicitedPushes) {
    for (int id : {1006, 1011, 1015, 1018, 1019, 1021}) {
        const auto message = ToWeb(id, " {\"error\":0, \"texts\":[\"早上好\"]}\n");
        ASSERT_TRUE(message);
        Json::Value result;
        ASSERT_TRUE(lightchat::ParseObject(*message, result));
        EXPECT_EQ(result["id"].asInt(), id);
        EXPECT_EQ(result["body"]["error"].asInt(), 0);
        EXPECT_EQ(result["body"]["texts"][0].asString(), "早上好");
    }
}

TEST(WebProtocol, RemovesLegacyPrivateRemarksFromFriendNotice) {
    const auto message = ToWeb(1011, R"({"applyuid":10,"desc":"你好","remark":"私有","request_remark":"私有"})");
    Json::Value result;
    ASSERT_TRUE(message && lightchat::ParseObject(*message, result));
    EXPECT_FALSE(result["body"].isMember("remark"));
    EXPECT_FALSE(result["body"].isMember("request_remark"));
    EXPECT_EQ(result["body"]["desc"].asString(), "你好");
}

TEST(WebProtocol, ApprovalKeepsOnlyTheApplicantsOwnRemark) {
    const auto message = ToWeb(1015, R"({"fromuid":8,"touid":10,"remark":"同桌","request_remark":"其他"})");
    Json::Value result;
    ASSERT_TRUE(message && lightchat::ParseObject(*message, result));
    EXPECT_EQ(8, result["body"]["fromuid"].asInt());
    EXPECT_EQ(10, result["body"]["touid"].asInt());
    EXPECT_EQ("同桌", result["body"]["remark"].asString());
    EXPECT_FALSE(result["body"].isMember("request_remark"));
}

TEST(WebProtocol, RejectsBadReplies) {
    EXPECT_FALSE(ToWeb(1005, "{}"));
    EXPECT_FALSE(ToWeb(32000, "{}"));
    for (auto value : {"", "[1]", "{", "{}{}"}) EXPECT_FALSE(ToWeb(1006, value));
}

TEST(WebProtocol, RejectsInvalidUtf8AndEmbeddedNullBytes) {
    for (auto invalid : {std::string(1, '\0'), std::string("\xc0\xaf"), std::string("\xf0\x9f")}) {
        const auto body = "{\"text\":\"" + invalid + "\"}";
        EXPECT_FALSE(ToWeb(1019, body));
        EXPECT_FALSE(ToTcp("{\"id\":1017,\"body\":" + body + "}"));
    }
}

TEST(WebProtocol, BoundsEnvelopeAndEncodedBodyIndependently) {
    auto body = [](size_t n) { return "{\"x\":\"" + std::string(n - 8, 'a') + "\"}"; };
    auto wrap = [](const std::string& data) { return "{\"id\":1023,\"body\":" + data + "}"; };
    auto encoded = ToTcp(wrap(body(kMaxBodySize)));
    ASSERT_TRUE(encoded);
    EXPECT_EQ(encoded->size(), kMaxBodySize + lightchat::frame::kHeaderSize);
    EXPECT_TRUE(ToWeb(1024, body(kMaxBodySize)));
    EXPECT_FALSE(ToWeb(1024, body(kMaxBodySize + 1)));
    EXPECT_FALSE(ToTcp(wrap(body(kMaxBodySize + 1))));
    EXPECT_FALSE(ToTcp(wrap("{}") + std::string(kMaxWebSize, ' ')));
}

TEST(WebRoutes, SelectsOnlyExactConfiguredNodeAndOrigin) {
    Routes routes("http://localhost:4173");
    routes.Add("node_a", "127.0.0.1", "9100");
    routes.Add("node_b", "127.0.0.1", "9101");
    const auto node = routes.Match("/ws/node_b", "http://localhost:4173");
    ASSERT_TRUE(node);
    EXPECT_EQ(node->port(), 9101);
    EXPECT_EQ(node->address().to_string(), "127.0.0.1");
    EXPECT_EQ(routes.PathFor("127.0.0.1", "9100"), "/ws/node_a");
    EXPECT_TRUE(routes.PathFor("127.0.0.1", "9102").empty());
    EXPECT_TRUE(routes.PathFor("localhost", "9100").empty());
    for (auto path : {"/ws/", "/ws/A", "/ws/node_a/", "/ws/node_a?port=9101", "/ws/127.0.0.1:9100"}) {
        EXPECT_FALSE(routes.Match(path, "http://localhost:4173"));
    }
    for (auto origin : {"", "null", "http://localhost:41730", "https://localhost:4173"}) {
        EXPECT_FALSE(routes.Match("/ws/node_a", origin));
    }
    EXPECT_FALSE(Routes("").Match("/ws/node_a", ""));
}

TEST(WebRoutes, RejectsAmbiguousOrMalformedConfiguration) {
    Routes routes("http://localhost:4173");
    routes.Add("a", "127.0.0.1", "9100");
    EXPECT_THROW(routes.Add("a", "127.0.0.1", "9101"), std::invalid_argument);
    EXPECT_THROW(routes.Add("b", "127.0.0.1", "9100"), std::invalid_argument);
    EXPECT_THROW(routes.Add("../a", "127.0.0.1", "9101"), std::invalid_argument);
    EXPECT_THROW(routes.Add("b", "invalid", "9101"), std::invalid_argument);
    for (auto port : {"", "0", "-1", "65536", "80x", " 80"}) {
        EXPECT_THROW(routes.Add("b", "127.0.0.1", port), std::invalid_argument);
    }
}

}  // namespace
