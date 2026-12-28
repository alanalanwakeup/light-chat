#include "Avatar.h"
#include <boost/beast/core/detail/base64.hpp>
#include <gtest/gtest.h>
#include <png.h>
#include <vector>

namespace {
using namespace lightchat::avatar;
using namespace lightchat::file;
namespace b64 = boost::beast::detail::base64;

std::string Encoded(std::string_view bytes) {
    std::string text(b64::encoded_size(bytes.size()), 0);
    b64::encode(text.data(), bytes.data(), bytes.size());
    return text;
}

std::string Png(unsigned width, unsigned height) {
    png_image image{};
    image.version = PNG_IMAGE_VERSION;
    image.width = width;
    image.height = height;
    image.format = PNG_FORMAT_RGBA;
    std::vector<unsigned char> pixels(PNG_IMAGE_SIZE(image), 127);
    size_t size = 0;
    if (!png_image_write_to_memory(&image, nullptr, &size, 0, pixels.data(), 0, nullptr)) return {};
    std::string bytes(size, 0);
    if (!png_image_write_to_memory(&image, bytes.data(), &size, 0, pixels.data(), 0, nullptr)) return {};
    bytes.resize(size);
    return bytes;
}

TEST(Avatar, DownloadOnlyAcceptsGeneratedAvatarIds) {
    const auto id = "avatar_" + std::string(32, 'a');
    EXPECT_EQ(FileKind::Avatar, DownloadFile(id));
    EXPECT_EQ(FileKind::LegacyAvatar, DownloadFile("avatar_1700000000000000_0"));
    EXPECT_EQ(FileKind::LegacyAvatar, DownloadFile("avatar_1700000000000000_0123456789abcdef"));
    for (auto value : {"", "file_1700000000000000_abcd", "avatar_1700000000000000_",
                       "avatar_1700000000000000_0123456789abcdef1", "avatar_1700000000000000_zz",
                       "avatar_1700000000000000_/a", "avatar_170000000000000x_ab", "../avatar.png"})
        EXPECT_EQ(FileKind::Invalid, DownloadFile(value));
    EXPECT_EQ(FileKind::Invalid, DownloadFile(id + "&x"));
    EXPECT_EQ(FileKind::Invalid, DownloadFile(id.substr(1)));
}

TEST(Avatar, ViewerMustBeOnePositiveAccountNumber) {
    EXPECT_EQ(7, ViewerId("7"));
    EXPECT_EQ(2147483647, ViewerId("2147483647"));
    for (auto value : {"", "0", "-7", "+7", "07", "2147483648", "7,8", "7 ", "7x"})
        EXPECT_EQ(0, ViewerId(value));
}

TEST(Avatar, UploadOnlyAcceptsCurrentFieldsAndServerAssignedId) {
    Json::Value input;
    input["uid"] = 7;
    input["token"] = "sample";
    input["file_id"] = "";
    input["file_name"] = "avatar.png";
    input["data"] = "sample";
    EXPECT_TRUE(ValidRequest(input));
    for (const auto& key : input.getMemberNames()) {
        auto missing = input;
        missing.removeMember(key);
        EXPECT_FALSE(ValidRequest(missing));
    }
    auto invalid = input;
    invalid["uid"] = 7.0;
    EXPECT_FALSE(ValidRequest(invalid));
    invalid["uid"] = 0;
    EXPECT_FALSE(ValidRequest(invalid));
    for (auto key : {"token", "file_id", "file_name", "data"}) {
        invalid = input;
        invalid[key] = 1;
        EXPECT_FALSE(ValidRequest(invalid));
    }
    input["file_id"] = "existing";
    EXPECT_FALSE(ValidRequest(input));
}

TEST(Avatar, ChecksBase64PaddingAndDecodedByteLimit) {
    std::string bytes;
    for (auto text : {"", "!", "A===", "AAAA=", "YQ=+", "YQ", "YQ==AAAA", "YQ==\n", "YR==", "YWF="})
        EXPECT_EQ(Invalid, Decode(text, bytes));
    for (auto text : {"a", "ab", "abc"}) {
        ASSERT_EQ(Ok, Decode(Encoded(text), bytes));
        EXPECT_EQ(text, bytes);
    }
    EXPECT_EQ(Ok, Decode(Encoded(std::string(kMaxBytes, 'x')), bytes));
    EXPECT_EQ(kMaxBytes, bytes.size());
    EXPECT_EQ(TooLarge, Decode(Encoded(std::string(kMaxBytes + 1, 'x')), bytes));
}

TEST(Avatar, ReencodesSquarePngWithoutTrailingPayload) {
    std::string result;
    for (auto edge : {1, 300, 512}) {
        const auto png = Png(edge, edge);
        ASSERT_FALSE(png.empty());
        EXPECT_EQ(Ok, Normalize(png + "discard", result));
        EXPECT_EQ(png, result);
    }
}

TEST(Avatar, RejectsOversizedRectangularOrBrokenImage) {
    std::string result;
    EXPECT_EQ(TooLarge, Normalize(Png(513, 513), result));
    EXPECT_EQ(Invalid, Normalize(Png(300, 299), result));
    EXPECT_EQ(Invalid, Normalize("broken", result));
    EXPECT_EQ(Invalid, Normalize(Png(32, 32).substr(0, 55), result));
}
}
