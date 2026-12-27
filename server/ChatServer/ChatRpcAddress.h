#pragma once

#include <string>

namespace lightchat {

// 本机监听和连接对端使用同一种地址格式。原有端口配置仍可单独使用。
inline std::string ChatRpcAddress(const std::string& host, const std::string& port,
                                  const std::string& socket) {
    return socket.empty() ? host + ":" + port : "unix:" + socket;
}

}  // namespace lightchat
