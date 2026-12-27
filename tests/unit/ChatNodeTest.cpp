#include "ChatRpcAddress.h"
#include "LoginCount.h"
#include <gtest/gtest.h>

TEST(ChatRpcAddress, UsesLegacyEndpointWithoutSocket) {
    EXPECT_EQ(lightchat::ChatRpcAddress("127.0.0.1", "9101", ""), "127.0.0.1:9101");
}

TEST(ChatRpcAddress, SocketDoesNotRequireNetworkEndpoint) {
    EXPECT_EQ(lightchat::ChatRpcAddress("", "", "/run/chat/b.sock"), "unix:/run/chat/b.sock");
}

TEST(ChatRpcAddress, SocketTakesPrecedenceOverPort) {
    EXPECT_EQ(lightchat::ChatRpcAddress("127.0.0.1", "9101", "/run/chat/a.sock"),
              "unix:/run/chat/a.sock");
}

namespace {
using lightchat::LoginCountUpdate;
using lightchat::NextLoginCount;

TEST(LoginCount, CountsReconnectWithoutDoublingReservedLogins) {
    EXPECT_EQ(NextLoginCount(LoginCountUpdate::Bind, 2, "1"), 2u);
    EXPECT_EQ(NextLoginCount(LoginCountUpdate::Bind, 2, "2"), 2u);
    EXPECT_EQ(NextLoginCount(LoginCountUpdate::Bind, 2, "3"), 3u);
}

TEST(LoginCount, DisconnectCannotUndercountRemainingSessions) {
    EXPECT_EQ(NextLoginCount(LoginCountUpdate::Disconnect, 0, "0"), 0u);
    EXPECT_EQ(NextLoginCount(LoginCountUpdate::Disconnect, 1, "1"), 1u);
    EXPECT_EQ(NextLoginCount(LoginCountUpdate::Disconnect, 1, "3"), 2u);
}

TEST(LoginCount, OnlyRefreshReplacesMissingInvalidOrStaleCounts) {
    for (const auto* value : {"", "-1", "2x", "999999999999999999999999"}) {
        EXPECT_FALSE(NextLoginCount(LoginCountUpdate::Bind, 1, value));
        EXPECT_FALSE(NextLoginCount(LoginCountUpdate::Disconnect, 1, value));
        EXPECT_EQ(NextLoginCount(LoginCountUpdate::Refresh, 1, value), 1u);
    }
    EXPECT_EQ(NextLoginCount(LoginCountUpdate::Refresh, 1, "3"), 1u);
}
}  // namespace
