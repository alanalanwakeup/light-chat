#include "ApplicationPage.h"
#include "TcpFrame.h"
#include "const.h"
#include <algorithm>

namespace lightchat {

std::string EncodeApplications(int uid, std::int64_t after, const ApplicationRows* rows,
                               const Json::Value* login) {
    Json::StreamWriterBuilder writer;
    writer["indentation"] = "";
    writer["emitUTF8"] = true;
    Json::Value body = login ? *login : Json::Value(Json::objectValue);
    body["uid"] = uid;
    body["error"] = Success;
    if (!rows) {
        body[login ? "apply_error" : "error"] = LOAD_CHAT_FAILED;
        return Json::writeString(writer, body);
    }

    auto count = std::min<std::size_t>(rows->size(), kApplicationsPerPage);
    for (std::size_t i = 0; i < count; ++i) {
        const auto& info = *rows->at(i);
        Json::Value item;
        item["uid"] = info._uid;
        item["name"] = info._name;
        item["icon"] = info._icon;
        item["lightchat_id"] = info._lightchat_id;
        item["sex"] = info._sex;
        item["desc"] = info._desc;
        item["status"] = info._status;
        body["apply_list"].append(item);
    }

    // 游标对应最后一条实际发出的记录。登录帧放不下时可从零单独请求。
    for (;;) {
        body["apply_cursor"] = std::to_string(count ? rows->at(count - 1)->_id : after);
        body["apply_more"] = count < rows->size();
        auto bytes = Json::writeString(writer, body);
        if (bytes.size() <= frame::kMaxBodySize) return bytes;
        if (!count || (count == 1 && !login)) {
            Json::Value error;
            error["error"] = LOAD_CHAT_FAILED;
            return Json::writeString(writer, error);
        }
        if (--count) body["apply_list"].resize(count);
        else body.removeMember("apply_list");
    }
}

}  // namespace lightchat
