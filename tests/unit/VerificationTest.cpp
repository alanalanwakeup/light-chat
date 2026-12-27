#include "Verification.h"
#include <gtest/gtest.h>

using namespace lightchat::verification;

TEST(Verification, AcceptsSingleAddressIncludingSubdomainsAndTags) {
    EXPECT_TRUE(ValidEmail("user@example.invalid"));
    EXPECT_TRUE(ValidEmail("a_b.2+tag@sub-1.example.invalid"));
    EXPECT_TRUE(ValidEmail(std::string(64, 'a') + "@example.invalid"));
    EXPECT_TRUE(ValidEmail(std::string(64, 'a') + "@" + std::string(63, 'b') + "." +
                           std::string(63, 'c') + "." + std::string(61, 'd')));
}

TEST(Verification, RejectsMalformedOrMultipleAddresses) {
    for (auto email : {"", "bad", "@example.invalid", "a@host", "a@@b.c", "a@.b", "a@b.",
                       "a..b@x.y", ".a@x.y", "a.@x.y", "a@x..y", "a@x.-y", "a@x-.y",
                       "a@x.y,b@x.y", "a b@x.y", "a@x.y\r\nBcc:b@x.y", "a@x.y\n", "a@x.y "}) {
        EXPECT_FALSE(ValidEmail(email));
    }
    EXPECT_FALSE(ValidEmail(std::string("a\0b@x.y", 7)));
    EXPECT_FALSE(ValidEmail(std::string(65, 'a') + "@example.invalid"));
    EXPECT_FALSE(ValidEmail("user@" + std::string(64, 'x') + ".invalid"));
    EXPECT_FALSE(ValidEmail(std::string(64, 'a') + "@" + std::string(63, 'b') + "." +
                            std::string(63, 'c') + "." + std::string(62, 'd')));
}

TEST(Verification, PreservesLeadingZerosAndExplainsOriginalExpiry) {
    EXPECT_EQ(FormatCode(0x0a3f), "0a3f");
    EXPECT_EQ(FormatCode(0), "0000");
    EXPECT_EQ(FormatCode(0xffff), "ffff");
    EXPECT_TRUE(ValidCode("0a3f"));
    for (auto value : {"", "123", "12345", "ABCD", "000g", "ab\nc"}) EXPECT_FALSE(ValidCode(value));
    EXPECT_EQ(kLifetimeSeconds, 600);
    EXPECT_EQ(kCooldownSeconds, 10);
    EXPECT_EQ(MailText("0a3f"), "您的验证码为 0a3f。自首次发送起 10 分钟内有效，重新获取不会延长有效期。");
}
