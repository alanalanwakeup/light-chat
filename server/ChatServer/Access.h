#pragma once
#include "const.h"
#include <json/json.h>
#include <functional>

namespace lightchat {

// 只有私聊成员才能查到另一方的 UID。查询失败和非成员都返回 0。
using FindPeer = std::function<int(int thread, int uid)>;
ErrorCodes Authorize(int uid, short message, const Json::Value& body, const FindPeer& peer);
ErrorCodes CheckTicket(bool found, const std::string& supplied, const std::string& stored);

} // namespace lightchat
