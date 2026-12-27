#pragma once

#include "data.h"
#include <json/json.h>
#include <memory>

namespace lightchat {

constexpr int kApplicationsPerPage = 10;
using ApplicationRows = std::vector<std::shared_ptr<ApplyInfo>>;

// 查询时多取一行判断是否还有下一页。登录与独立续页使用同一组字段。
std::string EncodeApplications(int uid, std::int64_t after, const ApplicationRows* rows,
                               const Json::Value* login = nullptr);

}  // namespace lightchat
