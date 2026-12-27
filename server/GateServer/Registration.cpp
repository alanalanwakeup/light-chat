#include "Registration.h"
#include "Auth.h"
#include "ProfileText.h"
#include "RedisConPool.h"
#include "Verification.h"
#include <crypt.h>

namespace lightchat {
namespace {
bool ValidPassword(const std::string& password) {
    constexpr auto allowed = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789!@#$%^&*.";
    return password.size() >= 6 && password.size() <= 15 &&
           password.find_first_not_of(allowed) == std::string::npos;
}

bool InitialIcon(const std::string& icon) {
    return icon.size() == sizeof(":/res/head_1.jpg") - 1 &&
           icon.compare(0, 11, ":/res/head_") == 0 && icon[11] >= '1' && icon[11] <= '5' &&
           icon.compare(12, 4, ".jpg") == 0;
}

// 用临时标记占住原键。即使进程在 MySQL 提交后退出，也不能再使用这次验证码。
constexpr char claim[] = R"(
local value = redis.call('GET', KEYS[1])
if not value then return 1003 end
local ttl = redis.call('PTTL', KEYS[1])
if ttl <= 0 or not string.match(value, '^[0-9a-f][0-9a-f][0-9a-f][0-9a-f]$') then return 1012 end
if value ~= ARGV[1] then
    if redis.call('INCR', KEYS[2]) >= 5 then
        redis.call('DEL', KEYS[1], KEYS[2])
        return 1003
    end
    redis.call('PEXPIRE', KEYS[2], ttl)
    return 1004
end
redis.call('SET', KEYS[1], ARGV[2], 'KEEPTTL')
redis.call('DEL', KEYS[2])
return 0
)";

constexpr char finish[] = R"(
-- 即使原码恰好过期，重置成功也要撤销之前的登录票据。
if KEYS[2] then redis.call('DEL', KEYS[2]) end
if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
if ARGV[2] == '' then return redis.call('DEL', KEYS[1]) end
redis.call('SET', KEYS[1], ARGV[2], 'KEEPTTL')
return 1
)";
} // namespace

ErrorCodes ReadRegistration(const Json::Value& body, Registration& input) {
    if (!body.isObject() || body.size() != 7 || body["sex"].type() != Json::intValue ||
        body["sex"].asInt64() != 0) return Error_Json;
    for (auto key : {"name", "email", "passwd", "confirm", "icon", "varifycode"})
        if (!body[key].isString()) return Error_Json;
    input = {ProfileName(body["name"].asString()), body["email"].asString(),
             body["passwd"].asString(), body["varifycode"].asString(), body["icon"].asString()};
    if (input.name.empty() || !verification::ValidEmail(input.email) ||
        !verification::ValidCode(input.code) || !InitialIcon(input.icon)) return Error_Json;

    if (!ValidPassword(input.password) || input.password != body["confirm"].asString()) return PasswdErr;
    return Success;
}

ErrorCodes ReadPasswordReset(const Json::Value& body, PasswordReset& input) {
    if (!body.isObject() || body.size() != 4) return Error_Json;
    for (auto key : {"user", "email", "passwd", "varifycode"})
        if (!body[key].isString()) return Error_Json;
    input = {FriendText(body["user"].asString()), body["email"].asString(),
             body["passwd"].asString(), body["varifycode"].asString()};
    if (input.handle.empty() || !verification::ValidEmail(input.email) ||
        !verification::ValidCode(input.code)) return Error_Json;
    // 旧 ID 可能短于新注册规则。按 VARCHAR(20) 的字符数限制，保留前导零。
    int length = 0;
    for (unsigned char ch : input.handle)
        if ((ch & 0xc0) != 0x80 && ++length > 20) return Error_Json;
    return ValidPassword(input.password) ? Success : PasswdErr;
}

std::string InitialHandle(std::mt19937& generator) {
    constexpr auto chars = "abcdefghijklmnopqrstuvwxyz0123456789";
    std::string id(std::uniform_int_distribution<int>(8, 12)(generator), ' ');
    std::uniform_int_distribution<int> index(0, 35);
    for (auto& ch : id) ch = chars[index(generator)];
    return id;
}

std::string HashPassword(const std::string& input) {
    char salt[CRYPT_GENSALT_OUTPUT_SIZE];
    crypt_data data{};
    if (!crypt_gensalt_rn("$y$", 0, nullptr, 0, salt, sizeof(salt))) return {};
    const auto hash = crypt_r(input.c_str(), salt, &data);
    if (!hash || hash[0] != '$') return {};
    return hash;
}

bool CheckPassword(const std::string& input, const std::string& stored) {
    if (input.empty() || stored.empty() || input.find('\0') != std::string::npos) return false;
    // 原有隔离测试账号直接比较。不能把哈希字符串本身当成有效输入。
    if (stored.front() != '$') return Matches(input, stored);
    if (stored.compare(0, 3, "$y$") != 0 || input.size() > 15) return false;
    crypt_data data{};
    const auto hash = crypt_r(input.c_str(), stored.c_str(), &data);
    return hash && stored == hash;
}

ErrorCodes WithEmailCode(const std::string& email, const std::string& code,
                         const std::function<AccountWrite()>& save) {
    try {
        static RedisConPool pool(5);
        auto* db = pool.getConnection();
        if (!db) return RegistrationFailed;
        Defer release([db] { pool.returnConnection(db); });
        const auto key = CODEPREFIX + email;
        const auto attempts = "code_errors:" + email;
        const auto marker = boost::uuids::to_string(boost::uuids::random_generator()());
        using Reply = std::unique_ptr<redisReply, decltype(&freeReplyObject)>;
        Reply result(static_cast<redisReply*>(redisCommand(db, "EVAL %s 2 %s %s %s %s",
            claim, key.c_str(), attempts.c_str(), code.c_str(), marker.c_str())), freeReplyObject);
        if (!result || result->type != REDIS_REPLY_INTEGER) return RegistrationFailed;
        if (result->integer == VarifyExpired) return VarifyExpired;
        if (result->integer == VarifyCodeErr) return VarifyCodeErr;
        if (result->integer != 0) return RegistrationFailed;

        const auto [status, revokeUid] = save();
        auto* reply = status == Success && revokeUid > 0
            ? redisCommand(db, "EVAL %s 2 %s utoken_%d %s %s", finish,
                           key.c_str(), revokeUid, marker.c_str(), "")
            : redisCommand(db, "EVAL %s 1 %s %s %s", finish,
                           key.c_str(), marker.c_str(), status == Success ? "" : code.c_str());
        Reply done(static_cast<redisReply*>(reply), freeReplyObject);
        if (!done || done->type != REDIS_REPLY_INTEGER)
            std::cerr << "Email code cleanup failed" << std::endl;
        return status;
    } catch (const std::exception&) {
        return RegistrationFailed;
    }
}
} // namespace lightchat
