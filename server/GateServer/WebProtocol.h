#pragma once

#include "TcpFrame.h"
#include <boost/asio/ip/tcp.hpp>
#include <optional>
#include <string>
#include <vector>

namespace lightchat::web {

inline constexpr std::size_t kMaxWebSize = frame::kMaxBodySize + 128;

std::optional<std::string> ToTcp(const std::string& message);
std::optional<std::string> ToWeb(std::uint16_t id, const std::string& body);

class Routes {
public:
    using Endpoint = boost::asio::ip::tcp::endpoint;
    explicit Routes(std::string origin);
    void Add(const std::string& name, const std::string& host, const std::string& port);
    std::optional<Endpoint> Match(const std::string& target, const std::string& origin) const;
    std::string PathFor(const std::string& host, const std::string& port) const;

private:
    struct Node {
        std::string path, host, port;
        Endpoint endpoint;
    };
    std::string origin_;
    std::vector<Node> nodes_;
};

}  // namespace lightchat::web
