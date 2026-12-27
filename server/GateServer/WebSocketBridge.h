#pragma once

#include "WebProtocol.h"
#include <boost/beast/http.hpp>

namespace lightchat::web {

const Routes& ConfiguredRoutes();

void Upgrade(boost::asio::ip::tcp::socket socket,
             boost::beast::http::request<boost::beast::http::dynamic_body> request,
             Routes::Endpoint endpoint);

}  // namespace lightchat::web
