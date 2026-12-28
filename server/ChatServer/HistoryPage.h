#pragma once

#include "data.h"
#include <memory>

namespace lightchat {

constexpr int kThreadsPerPage = 10;
using ThreadRows = std::vector<std::shared_ptr<ChatThreadInfo>>;

std::string EncodeThreads(int uid, const ThreadRows* threads, bool more, int next);

// 保留旧协议字段，必要时在 TCP 帧边界前提前结束本页。
std::string EncodeHistory(int thread, int uid, const PageResult* page);

// 1014 面向通过方。投递 1015 时传入申请人的编号，result.peer 必须是通过方。
std::string EncodeApproval(const FriendApproval& result, int applicant = 0);

}  // namespace lightchat
