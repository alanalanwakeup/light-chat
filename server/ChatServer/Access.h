#pragma once
#include "const.h"
#include <json/json.h>
#include <functional>
#include <string>

struct ApplyInfo;

namespace lightchat {

// 1011 只展示该申请人最新的待处理记录。
Json::Value FriendNotice(int from, int to, const ApplyInfo& info);

// 只有私聊成员才能查到另一方的 UID。查询失败和非成员都返回 0。
using FindPeer = std::function<int(int thread, int uid)>;
ErrorCodes Authorize(int uid, short message, const Json::Value& body, const FindPeer& peer);
// 验证消息和好友备注共用此规则。去掉首尾空白，非单行、编码错误、空值或超过 255 字节时返回空串。
std::string FriendText(const std::string& input);
// 仅供完整 LightChat ID 未命中时回退。没有有效的正数编号时返回 0。
int SearchFallbackUid(const std::string& key);
ErrorCodes CheckTicket(bool found, const std::string& supplied, const std::string& stored);

} // namespace lightchat
