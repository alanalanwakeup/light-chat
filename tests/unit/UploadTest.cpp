#include "FileProtocol.h"
#include <boost/beast/core/detail/base64.hpp>
#include <gtest/gtest.h>
#include <sstream>

namespace {
using namespace lightchat::file;

Json::Value Init() {
    Json::Value input;
    input["uid"] = 7;
    input["token"] = "sample";
    input["file_id"] = input["unique_id"] = "11111111-2222-4333-8444-555555555555";
    input["file_name"] = "记录.bin";
    input["file_size"] = 16387;
    return input;
}

TEST(Download, RequireFileOffsetAndPositiveMessage) {
    Download request;
    const auto query = "file_id=" + Init()["file_id"].asString() + "&offset=";
    ASSERT_EQ(Ok, ParseDownload(query + "0", "41", request));
    EXPECT_EQ(41, request.message);
    EXPECT_EQ(0u, request.offset);
    EXPECT_EQ(Init()["file_id"].asString(), request.id);
    EXPECT_EQ(Ok, ParseDownload(query + "104857600", "9223372036854775807", request));
    for (auto value : {"", "-1", "+1", " 1", "1.0", "0&offset=1", "4294967296"})
        EXPECT_EQ(Invalid, ParseDownload(query + value, "41", request));
    for (auto value : {"", "0", "-1", "1.0", "41,42", "9223372036854775808"})
        EXPECT_EQ(Invalid, ParseDownload(query + "0", value, request));
    EXPECT_EQ(Invalid, ParseDownload("file_id=bad&offset=0", "41", request));
    EXPECT_EQ(Invalid, ParseDownload(query, "41", request));
}

TEST(Download, BinaryChunksAndEmptyEnd) {
    Download request{Init()["file_id"].asString(), 41, 0};
    std::string bytes(16384, 0);
    for (size_t i = 0; i < bytes.size(); ++i) bytes[i] = static_cast<char>(i % 256);
    std::istringstream stream(bytes + std::string("\0\xff" "A", 3));
    Json::Value reply;
    ASSERT_EQ(Ok, ReadChunk(stream, request, 16387, reply));
    EXPECT_EQ(0u, reply["offset"].asUInt());
    EXPECT_FALSE(reply["complete"].asBool());
    std::string decoded;
    ASSERT_EQ(Ok, DecodeBase64(reply["data"].asString(), 16384, decoded));
    EXPECT_EQ(bytes, decoded);
    request.offset = 16384;
    ASSERT_EQ(Ok, ReadChunk(stream, request, 16387, reply));
    EXPECT_EQ(request.id, reply["file_id"].asString());
    EXPECT_EQ(16387u, reply["file_size"].asUInt());
    EXPECT_EQ(16384u, reply["offset"].asUInt());
    EXPECT_TRUE(reply["complete"].asBool());
    EXPECT_EQ("AP9B", reply["data"].asString());
    for (unsigned offset : {16387u, 16388u}) {
        request.offset = offset;
        ASSERT_EQ(Ok, ReadChunk(stream, request, 16387, reply));
        EXPECT_TRUE(reply["complete"].asBool());
        EXPECT_EQ("", reply["data"].asString());
    }
}

TEST(Download, ChangedLengthNeverReturnsPartialContent) {
    std::istringstream stream("ab");
    Download request{Init()["file_id"].asString(), 41, 0};
    Json::Value reply;
    EXPECT_EQ(StorageError, ReadChunk(stream, request, 3, reply));
    EXPECT_EQ(StorageError, ReadChunk(stream, request, 1, reply));
    EXPECT_FALSE(reply.isMember("data"));
}

Json::Value Chunk(unsigned offset, const std::string& data) {
    auto input = Init();
    input["category"] = "file";
    input["offset"] = offset;
    input["data"] = data;
    return input;
}

TEST(Upload, ExactFieldsAndIdentity) {
    Upload upload;
    auto input = Init();
    ASSERT_EQ(Ok, ParseUpload(input, false, upload));
    EXPECT_EQ(7, upload.uid);
    EXPECT_EQ("记录.bin", upload.name);
    EXPECT_EQ(16387u, upload.size);
    EXPECT_EQ(input["file_id"].asString(), upload.id);
    EXPECT_EQ(Invalid, ParseUpload(input, true, upload));
    for (const auto& key : input.getMemberNames()) {
        auto missing = input;
        missing.removeMember(key);
        EXPECT_EQ(Invalid, ParseUpload(missing, false, upload));
    }
    for (Json::Value uid : {Json::Value(0), Json::Value(-1), Json::Value("7"), Json::Value(7.0)}) {
        auto bad = input;
        bad["uid"] = uid;
        EXPECT_EQ(Invalid, ParseUpload(bad, false, upload));
    }
    input["token"] = "";
    EXPECT_EQ(Invalid, ParseUpload(input, false, upload));
    input = Init();
    input["path"] = "ignored";
    EXPECT_EQ(Invalid, ParseUpload(input, false, upload));
}

TEST(Upload, OnlyMatchingIdsAndPlainFileNames) {
    Upload upload;
    auto input = Init();
    input["unique_id"] = "other";
    EXPECT_EQ(Invalid, ParseUpload(input, false, upload));
    for (auto id : {"", "avatar_1700000000000000_abcd", "../x", "11111111-2222-4333-8444-55555555555z",
                    "11111111/2222-4333-8444-555555555555", "11111111222243338444555555555555"}) {
        input["file_id"] = input["unique_id"] = id;
        EXPECT_EQ(Invalid, ParseUpload(input, false, upload));
    }
    input = Init();
    for (auto name : {"", ".", "..", "a/b", "a\\b", "x\n", "bad\xff"}) {
        input["file_name"] = name;
        EXPECT_EQ(Invalid, ParseUpload(input, false, upload));
    }
    input["file_name"] = std::string(255, 'x');
    EXPECT_EQ(Ok, ParseUpload(input, false, upload));
    input["file_name"] = std::string(256, 'x');
    EXPECT_EQ(Invalid, ParseUpload(input, false, upload));
}

TEST(Upload, FileSizeIsAnIntegerFromOneToOneHundredMiB) {
    auto input = Init();
    Upload upload;
    for (Json::Value size : {Json::Value(0), Json::Value(-1), Json::Value(1.5), Json::Value("100")}) {
        input["file_size"] = size;
        EXPECT_EQ(Invalid, ParseUpload(input, false, upload));
    }
    for (unsigned size : {1u, 104857600u, 104857601u}) {
        input["file_size"] = size;
        EXPECT_EQ(size <= 104857600 ? Ok : TooLarge, ParseUpload(input, false, upload));
    }
}

TEST(Upload, ChunkAndLastBytes) {
    namespace b64 = boost::beast::detail::base64;
    Upload upload;
    std::string data(16384, 0);
    for (size_t i = 0; i < data.size(); ++i) data[i] = static_cast<char>(i % 256);
    std::string text(b64::encoded_size(data.size()), 0);
    b64::encode(text.data(), data.data(), data.size());
    ASSERT_EQ(Ok, ParseUpload(Chunk(0, text), true, upload));
    EXPECT_EQ(data, upload.bytes);
    data += 'a';
    b64::encode(text.data(), data.data(), data.size());
    EXPECT_EQ(TooLarge, ParseUpload(Chunk(0, text), true, upload));
    ASSERT_EQ(Ok, ParseUpload(Chunk(16384, "AP9B"), true, upload));
    EXPECT_EQ(16384u, upload.offset);
    EXPECT_EQ(std::string("\0\xff" "A", 3), upload.bytes);
    EXPECT_EQ(TooLarge, ParseUpload(Chunk(16385, "AP9B"), true, upload));
}

TEST(Upload, RefuseBadChunkBeforeWriting) {
    Upload upload;
    for (auto data : {"", "AA", "AA*A", "AB==", "YQ=!"})
        EXPECT_EQ(Invalid, ParseUpload(Chunk(0, data), true, upload));
    for (Json::Value offset : {Json::Value(-1), Json::Value(16388), Json::Value(0.0), Json::Value("0")}) {
        auto input = Chunk(0, "YQ==");
        input["offset"] = offset;
        EXPECT_EQ(Invalid, ParseUpload(input, true, upload));
    }
    auto input = Chunk(0, "YQ==");
    input["category"] = "avatar";
    EXPECT_EQ(Invalid, ParseUpload(input, true, upload));
}
}
