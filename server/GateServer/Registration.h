#pragma once
#include "const.h"
#include <random>

namespace lightchat {

struct Registration {
    std::string name, email, password, code, icon;
};

ErrorCodes ReadRegistration(const Json::Value& body, Registration& input);
std::string InitialHandle(std::mt19937& generator);
std::string HashPassword(const std::string& input);
bool CheckPassword(const std::string& input, const std::string& stored);

// 验证通过后只允许一个请求写库。写库失败时保留原有效期。
ErrorCodes WithEmailCode(const std::string& email, const std::string& code,
                         const std::function<ErrorCodes()>& save);

} // namespace lightchat
