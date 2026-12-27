#pragma once

#include "data.h"

namespace lightchat {

// 保留旧协议字段，必要时在 TCP 帧边界前提前结束本页。
std::string EncodeHistory(int thread, int uid, const PageResult* page);

std::string EncodeApproval(const FriendApproval& result);

}  // namespace lightchat
