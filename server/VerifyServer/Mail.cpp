#include "Mail.h"
#include "Verification.h"
#include <curl/curl.h>
#include <algorithm>
#include <cstring>
#include <memory>

namespace lightchat::verification {
namespace {
std::size_t ReadMail(char* dest, std::size_t size, std::size_t count, void* source) {
    auto& rest = *static_cast<std::string_view*>(source);
    const auto n = std::min(size * count, rest.size());
    std::memcpy(dest, rest.data(), n);
    rest.remove_prefix(n);
    return n;
}
}

bool SendMail(const std::string& socket, const std::string& from,
              const std::string& email, const std::string& code) {
    if (socket.empty() || !ValidEmail(from) || !ValidEmail(email) || !ValidCode(code)) return false;
    std::unique_ptr<CURL, decltype(&curl_easy_cleanup)> curl(curl_easy_init(), curl_easy_cleanup);
    std::unique_ptr<curl_slist, decltype(&curl_slist_free_all)> recipients(
        curl_slist_append(nullptr, email.c_str()), curl_slist_free_all);
    if (!curl || !recipients) return false;

    // 主题为「验证码」。只连接配置指定的本机 SMTP 中继，不从环境读取代理。
    const auto message = "From: LightChat <" + from + ">\r\nTo: <" + email +
        ">\r\nSubject: =?UTF-8?B?6aqM6K+B56CB?=\r\nMIME-Version: 1.0\r\n"
        "Content-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: 8bit\r\n\r\n"
        + MailText(code) + "\r\n";
    std::string_view rest = message;
    auto* handle = curl.get();
    return curl_easy_setopt(handle, CURLOPT_URL, "smtp://localhost") == CURLE_OK &&
           curl_easy_setopt(handle, CURLOPT_PROXY, "") == CURLE_OK &&
           curl_easy_setopt(handle, CURLOPT_UNIX_SOCKET_PATH, socket.c_str()) == CURLE_OK &&
           curl_easy_setopt(handle, CURLOPT_NOSIGNAL, 1L) == CURLE_OK &&
           curl_easy_setopt(handle, CURLOPT_TIMEOUT_MS, 4000L) == CURLE_OK &&
           curl_easy_setopt(handle, CURLOPT_MAIL_FROM, from.c_str()) == CURLE_OK &&
           curl_easy_setopt(handle, CURLOPT_MAIL_RCPT, recipients.get()) == CURLE_OK &&
           curl_easy_setopt(handle, CURLOPT_READFUNCTION, ReadMail) == CURLE_OK &&
           curl_easy_setopt(handle, CURLOPT_READDATA, &rest) == CURLE_OK &&
           curl_easy_setopt(handle, CURLOPT_UPLOAD, 1L) == CURLE_OK &&
           curl_easy_perform(handle) == CURLE_OK;
}
} // namespace lightchat::verification
