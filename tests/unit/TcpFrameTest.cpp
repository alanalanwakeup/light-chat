#include "TcpFrame.h"
#include "const.h"

#include <gtest/gtest.h>

#include <charconv>
#include <stdexcept>
#include <string>
#include <string_view>

namespace {
using lightchat::frame::DecodeHeader;
using lightchat::frame::Encode;
using lightchat::frame::kHeaderSize;

struct FrameSample {
    std::uint16_t id;
    std::string_view body;
    std::string_view hex;
};

struct HeaderSample {
    std::string_view hex;
    std::uint16_t length;
    std::string_view expected;
};

#include "tcp_samples.inc"

std::string FromHex(std::string_view hex) {
    if (hex.size() % 2 != 0) {
        throw std::invalid_argument("十六进制样本缺少半个字节");
    }
    std::string bytes;
    while (!hex.empty()) {
        unsigned int value;
        auto end = hex.data() + 2;
        auto result = std::from_chars(hex.data(), end, value, 16);
        if (result.ec != std::errc{} || result.ptr != end) {
            throw std::invalid_argument("十六进制样本包含非法字符");
        }
        bytes.push_back(static_cast<char>(value));
        hex.remove_prefix(2);
    }
    return bytes;
}

class LegacyFrame : public testing::TestWithParam<FrameSample> {};

TEST_P(LegacyFrame, EncodeMatchesClientBytes) {
    const auto& sample = GetParam();
    const auto frame = Encode(sample.id, sample.body);
    ASSERT_TRUE(frame);
    EXPECT_EQ(*frame, FromHex(sample.hex));
}

TEST_P(LegacyFrame, DecodeReadsIdAndBodyByteCount) {
    const auto& sample = GetParam();
    const auto bytes = FromHex(sample.hex);
    const auto header = DecodeHeader(std::string_view(bytes).substr(0, kHeaderSize));
    ASSERT_TRUE(header);
    EXPECT_EQ(header->id, sample.id);
    EXPECT_EQ(header->length, sample.body.size());
    EXPECT_EQ(bytes.size(), header->length + kHeaderSize);
    EXPECT_EQ(bytes.substr(kHeaderSize), sample.body);
}

INSTANTIATE_TEST_SUITE_P(Client, LegacyFrame, testing::ValuesIn(frames),
    [](const auto& info) { return "Id" + std::to_string(info.param.id); });

class BodyLength : public testing::TestWithParam<HeaderSample> {};

TEST_P(BodyLength, CheckBeforeReadingBody) {
    const auto& sample = GetParam();
    const auto bytes = FromHex(sample.hex);
    ASSERT_EQ(bytes.size(), 4u);
    ASSERT_EQ(bytes.substr(0, 2), FromHex("03ff"));
    ASSERT_EQ(static_cast<unsigned char>(bytes[2]), sample.length >> 8);
    ASSERT_EQ(static_cast<unsigned char>(bytes[3]), sample.length & 0xff);
    const auto header = DecodeHeader(bytes);
    if (sample.expected == "reject") {
        EXPECT_FALSE(header);
    } else {
        ASSERT_TRUE(header);
        EXPECT_EQ(header->id, ID_HEART_BEAT_REQ);
        EXPECT_EQ(header->length, sample.length);
    }
}

INSTANTIATE_TEST_SUITE_P(Boundary, BodyLength, testing::ValuesIn(headers),
    [](const auto& info) { return "Bytes" + std::to_string(info.param.length); });

TEST(TcpFrame, MessageIdsMatchClient) {
    EXPECT_EQ(MSG_CHAT_LOGIN, 1005);
    EXPECT_EQ(ID_TEXT_CHAT_MSG_REQ, 1017);
    EXPECT_EQ(ID_HEART_BEAT_REQ, 1023);
    EXPECT_EQ(ID_LOAD_CHAT_MSG_REQ, 1029);
}

TEST(TcpFrame, HeaderRequiresExactlyFourBytes) {
    const auto bytes = FromHex("03ff00027b7d");
    for (std::size_t n = 0; n < 4; ++n) {
        EXPECT_FALSE(DecodeHeader(std::string_view(bytes).substr(0, n)));
    }
    EXPECT_FALSE(DecodeHeader(bytes));
}

TEST(TcpFrame, RejectsIdsAboveLegacyLimit) {
    EXPECT_TRUE(DecodeHeader(FromHex("7d000002")));
    EXPECT_FALSE(DecodeHeader(FromHex("7d010002")));
    EXPECT_FALSE(DecodeHeader(FromHex("ffff0002")));
    EXPECT_FALSE(Encode(32001, "{}"));
    EXPECT_FALSE(Encode(65535, "{}"));
}

TEST(TcpFrame, EncodeChecksSizeBeforeNarrowing) {
    EXPECT_FALSE(Encode(ID_TEXT_CHAT_MSG_REQ, ""));
    for (std::size_t length : {32001, 32768, 65535, 65537}) {
        EXPECT_FALSE(Encode(ID_TEXT_CHAT_MSG_REQ, std::string(length, 'x')));
    }
}

TEST(TcpFrame, MinimumBodyIsOneByte) {
    const auto bytes = FromHex("03ff000130");
    const auto frame = Encode(ID_HEART_BEAT_REQ, "0");
    ASSERT_TRUE(frame);
    EXPECT_EQ(*frame, bytes);
    const auto header = DecodeHeader(std::string_view(bytes).substr(0, 4));
    ASSERT_TRUE(header);
    EXPECT_EQ(header->length, 1);
}

TEST(TcpFrame, MaximumBodyDoesNotIncludeHeader) {
    const std::string body(32000, 'x');
    const auto frame = Encode(ID_HEART_BEAT_REQ, body);
    ASSERT_TRUE(frame);
    EXPECT_EQ(frame->size(), 32004u);
    EXPECT_EQ(frame->substr(0, 4), FromHex("03ff7d00"));
    EXPECT_EQ(frame->substr(4), body);
}

TEST(TcpFrame, BodyBytesAreCopiedVerbatim) {
    const auto frame = Encode(MSG_CHAT_LOGIN, std::string_view("a\0b", 3));
    ASSERT_TRUE(frame);
    EXPECT_EQ(*frame, FromHex("03ed0003610062"));
}

}  // namespace
