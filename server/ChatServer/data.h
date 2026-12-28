#pragma once
#include <cstdint>
#include <optional>
#include <string>
#include <vector>
struct UserInfo {
	UserInfo():name(""), uid(0),email(""),lightchat_id(""),desc(""),sex(0), icon(""), remark("") {}
	std::string name;
	int uid;
	std::string email;
	std::string lightchat_id;
	std::string lightchat_id_updated_at;
	std::string lightchat_id_next_update_date;
	std::string desc;
	int sex;
	std::string icon;
	std::string remark;
};

struct ProfileUpdate {
	std::optional<std::string> icon;
	std::optional<std::string> name;
	std::optional<int> sex;
	std::optional<std::string> lightchat_id;
};

struct ProfileResult {
	UserInfo user;
	std::string previous_lightchat_id;
};

struct SearchResult {
	int uid = 0;
	std::string name;
	std::string lightchat_id;
	int sex = 0;
	bool relation_active = false;
};

struct ApplyInfo {
	ApplyInfo(int uid, std::string name, std::string desc,
		std::string icon, std::string lightchat_id, int sex, int status, std::int64_t id = 0)
		:_id(id),_uid(uid),_name(name),_desc(desc),
		_icon(icon),_lightchat_id(lightchat_id),_sex(sex),_status(status){}

	std::int64_t _id;
	int _uid;
	std::string _name;
	std::string _desc;
	std::string _icon;
	std::string _lightchat_id;
	int _sex;
	int _status;
};

//聊天线程信息
struct ChatThreadInfo {
	int _thread_id;
	std::string _type;     // always private
	int _user1_id;
	int _user2_id;
	int _unread_count = 0;
	int _latest_message_id = 0;
	std::string _latest_key;
	std::string _latest_content;
	std::string _latest_time;
};

//聊天消息信息
struct ChatMessage {
	int message_id;
	int thread_id;
	int sender_id;
	int recv_id;
	std::string unique_id;
	std::string content;
	std::string chat_time;
	int status;
};

// 由审批事务返回的消息编号，供申请人所在节点核对已提交记录。
struct ApprovalRef {
    int approver;
    int applicant;
    int thread_id;
    int introduction_id;  // 旧申请的验证消息为空时为 0
    int confirmation_id;
};

struct FriendApproval {
    UserInfo peer;
    int thread_id = 0;
    int last_read_message_id = 0;
    std::vector<ChatMessage> messages;

    void SetMessages(int recipient, const std::string& description, const std::string& timestamp) {
        messages.clear();
        if (!description.empty()) {
            messages.push_back({0, thread_id, peer.uid, recipient, "", description, timestamp, 2});
        }
        messages.push_back({0, thread_id, recipient, peer.uid, "", "We are friends now!", timestamp, 2});
    }
};

// 查询结果结构，增加next_cursor字段
struct PageResult {
	std::vector<ChatMessage> messages;
	bool load_more;
	int next_cursor;  // 本页最后一条message_id，用于下次查询
};
