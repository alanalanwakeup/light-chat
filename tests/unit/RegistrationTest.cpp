#include "Registration.h"
#include <gtest/gtest.h>

namespace lightchat {
namespace {
Json::Value Request() {
    Json::Value body;
    body["name"] = "　晨光 ";
    body["email"] = "user@example.invalid";
    body["passwd"] = body["confirm"] = std::string(6, 'a');
    body["varifycode"] = "0a3f";
    body["icon"] = ":/res/head_2.jpg";
    body["sex"] = 0;
    return body;
}

TEST(Registration, NormalizesNameAndAcceptsOnlyBuiltInImages) {
    Registration input;
    auto body = Request();
    for (int i = 1; i <= 5; ++i) {
        body["icon"] = ":/res/head_" + std::to_string(i) + ".jpg";
        EXPECT_EQ(Success, ReadRegistration(body, input));
        EXPECT_EQ("晨光", input.name);
        EXPECT_EQ(body["icon"].asString(), input.icon);
    }
    for (auto icon : {"", ":/res/head_0.jpg", ":/res/head_6.jpg", "https://example.invalid/pic"}) {
        body["icon"] = icon;
        EXPECT_EQ(Error_Json, ReadRegistration(body, input));
    }
}

TEST(Registration, RejectsMissingForeignOrInvalidFields) {
    Registration input;
    for (const auto& key : Request().getMemberNames()) {
        auto body = Request();
        body[key] = true;
        EXPECT_EQ(Error_Json, ReadRegistration(body, input));
        body.removeMember(key);
        EXPECT_EQ(Error_Json, ReadRegistration(body, input));
    }
    auto body = Request();
    body["uid"] = 7;
    EXPECT_EQ(Error_Json, ReadRegistration(body, input));
    for (auto key : {"name", "email", "varifycode"}) {
        body = Request();
        body[key] = "　";
        EXPECT_EQ(Error_Json, ReadRegistration(body, input));
    }
    body = Request();
    body["name"] = std::string(65, 'x');
    EXPECT_EQ(Error_Json, ReadRegistration(body, input));
    body = Request();
    body["sex"] = 1;
    EXPECT_EQ(Error_Json, ReadRegistration(body, input));
}

TEST(Registration, ValidatesBothEntriesLikeQt) {
    Registration input;
    auto body = Request();
    body["confirm"] = std::string(6, 'b');
    EXPECT_EQ(PasswdErr, ReadRegistration(body, input));
    for (auto invalid : {std::string(5, 'a'), std::string(16, 'a'), std::string(6, ' '), std::string(6, '_')}) {
        body["passwd"] = body["confirm"] = invalid;
        EXPECT_EQ(PasswdErr, ReadRegistration(body, input));
    }
    body["passwd"] = body["confirm"] = std::string(6, 'A') + "!@#$%^&*.";
    EXPECT_EQ(Success, ReadRegistration(body, input));
}

TEST(Registration, InitialIdsUseLowercaseLettersAndDigits) {
    std::mt19937 rng(42);
    for (int i = 0; i < 100; ++i) {
        const auto id = InitialHandle(rng);
        EXPECT_GE(id.size(), 8u);
        EXPECT_LE(id.size(), 12u);
        EXPECT_EQ(id.find_first_not_of("abcdefghijklmnopqrstuvwxyz0123456789"), id.npos);
    }
}

TEST(Registration, DoesNotTreatHashAsLegacyInput) {
    const auto sample = std::string(8, 't');
    EXPECT_TRUE(CheckPassword(sample, sample));
    EXPECT_FALSE(CheckPassword("", ""));
    EXPECT_FALSE(CheckPassword("$y$invalid", "$y$invalid"));
    EXPECT_FALSE(CheckPassword(sample + '\0', sample));
}
} // namespace
} // namespace lightchat
