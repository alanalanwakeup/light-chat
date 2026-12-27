#pragma once
#include <string>

namespace lightchat::verification {
bool SendMail(const std::string& socket, const std::string& from,
              const std::string& email, const std::string& code);
}
