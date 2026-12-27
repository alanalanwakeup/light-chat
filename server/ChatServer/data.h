#pragma once
#include <cstdint>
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

struct SearchResult {
	int uid = 0;
	std::string name;
	std::string lightchat_id;
	int sex = 0;
	bool relation_active = false;
};

struct ApplyInfo {
	ApplyInfo(int uid, std::string name, std::string desc,
		std::string icon, std::string lightchat_id, int sex, int status,
		std::string request_remark = "")
		:_uid(uid),_name(name),_desc(desc),
		_icon(icon),_lightchat_id(lightchat_id),_sex(sex),_status(status),
		_request_remark(request_remark){}

	int _uid;
	std::string _name;
	std::string _desc;
	std::string _icon;
	std::string _lightchat_id;
	int _sex;
	int _status;
	std::string _request_remark;
};

//聊天线程信息
struct ChatThreadInfo {
	int _thread_id;
	std::string _type;     // always private
	int _user1_id;
	int _user2_id;
	int _unread_count = 0;
	int _latest_message_id = 0;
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

// 查询结果结构，增加next_cursor字段
struct PageResult {
	std::vector<ChatMessage> messages;
	bool load_more;
	int next_cursor;  // 本页最后一条message_id，用于下次查询
};
