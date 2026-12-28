#include "Access.h"
#include "HistoryPage.h"
#include "FileMessage.h"
#include "TcpFrame.h"
#include "ApplicationPage.h"
#include "Auth.h"
#include "LogicSystem.h"
#include "AvatarUrl.h"
#include "MysqlMgr.h"
#include "const.h"
#include "RedisMgr.h"
#include "UserMgr.h"
#include "ChatGrpcClient.h"
#include <string>
#include "CServer.h"
#include "utils.h"
#include <vector>
using namespace std;

LogicSystem::LogicSystem():_b_stop(false), _p_server(nullptr){
	RegisterCallBacks();
	_worker_thread = std::thread (&LogicSystem::DealMsg, this);
}

LogicSystem::~LogicSystem() {
	Stop();
}

void LogicSystem::Stop() {
	{
		std::lock_guard<std::mutex> lock(_mutex);
		_b_stop = true;
	}
	_consume.notify_one();
	if (_worker_thread.joinable()) _worker_thread.join();
	_p_server.reset();
}

void LogicSystem::PostMsgToQue(shared_ptr < LogicNode> msg) {
	std::unique_lock<std::mutex> unique_lk(_mutex);
	_msg_que.push(msg);
	//由0变为1则发送通知信号
	if (_msg_que.size() == 1) {
		unique_lk.unlock();
		_consume.notify_one();
	}
}

void LogicSystem::SetServer(std::shared_ptr<CServer> pserver) {
	_p_server = pserver;
}

void LogicSystem::DealMsg() {
	for (;;) {
		std::unique_lock<std::mutex> lock(_mutex);
		_consume.wait(lock, [this] { return _b_stop || !_msg_que.empty(); });
		if (_msg_que.empty()) return;
		auto msg = _msg_que.front();
		_msg_que.pop();
		lock.unlock();

		const auto id = msg->_msg_id;
		const auto handler = _fun_callbacks.find(id);
		const auto& session = msg->_session;
		if (handler == _fun_callbacks.end() || session->IsClosed() ||
			!_p_server->CheckValid(session->GetSessionId())) continue;

		// 只解析一次。处理函数使用此连接绑定的身份，历史请求不要求客户端声明 UID。
		const auto uid = session->GetUserId();
		Json::Value root;
		auto error = Error_Json;
		if (lightchat::ParseObject(msg->_body, root)) {
			error = lightchat::Authorize(uid, id, root, [](int thread_id, int user) {
				return MysqlMgr::GetInstance()->PrivatePeer(thread_id, user);
			});
		}
		if (error != Success) {
			Json::Value response;
			response["error"] = error;
			// 所有已注册请求的响应编号均为请求编号加一。
			session->Send(response.toStyledString(), id + 1);
			continue;
		}
		handler->second(session, uid, root);
	}
}

void LogicSystem::RegisterCallBacks() {
	_fun_callbacks[MSG_CHAT_LOGIN] = std::bind(&LogicSystem::LoginHandler, this,
		placeholders::_1, placeholders::_2, placeholders::_3);

	_fun_callbacks[ID_SEARCH_USER_REQ] = std::bind(&LogicSystem::SearchUser, this,
		placeholders::_1, placeholders::_2, placeholders::_3);

	_fun_callbacks[ID_LOAD_APPLICATIONS_REQ] = std::bind(&LogicSystem::LoadApplications, this,
		placeholders::_1, placeholders::_2, placeholders::_3);

	_fun_callbacks[ID_ADD_FRIEND_REQ] = std::bind(&LogicSystem::ApplyFriend, this,
		placeholders::_1, placeholders::_2, placeholders::_3);

	_fun_callbacks[ID_AUTH_FRIEND_REQ] = std::bind(&LogicSystem::ApproveFriend, this,
		placeholders::_1, placeholders::_2, placeholders::_3);

	_fun_callbacks[ID_TEXT_CHAT_MSG_REQ] = std::bind(&LogicSystem::DealChatTextMsg, this,
		placeholders::_1, placeholders::_2, placeholders::_3);

	_fun_callbacks[ID_HEART_BEAT_REQ] = std::bind(&LogicSystem::HeartBeatHandler, this,
		placeholders::_1, placeholders::_2, placeholders::_3);

	_fun_callbacks[ID_LOAD_CHAT_THREAD_REQ] = std::bind(&LogicSystem::GetUserThreadsHandler, this,
		placeholders::_1, placeholders::_2, placeholders::_3);

	_fun_callbacks[ID_CREATE_PRIVATE_CHAT_REQ] = std::bind(&LogicSystem::CreatePrivateChat, this,
		placeholders::_1, placeholders::_2, placeholders::_3);

	_fun_callbacks[ID_LOAD_CHAT_MSG_REQ] = std::bind(&LogicSystem::LoadChatMsg, this,
		placeholders::_1, placeholders::_2, placeholders::_3);
	_fun_callbacks[ID_UPDATE_USER_PROFILE_REQ] = std::bind(&LogicSystem::UpdateUserProfile, this,
		placeholders::_1, placeholders::_2, placeholders::_3);
	_fun_callbacks[ID_MARK_THREAD_READ_REQ] = std::bind(&LogicSystem::MarkThreadRead, this,
		placeholders::_1, placeholders::_2, placeholders::_3);
	_fun_callbacks[ID_UPDATE_FRIEND_REMARK_REQ] = std::bind(&LogicSystem::UpdateFriendRemark, this,
		placeholders::_1, placeholders::_2, placeholders::_3);
	_fun_callbacks[ID_DELETE_FRIEND_REQ] = std::bind(&LogicSystem::DeleteFriend, this,
		placeholders::_1, placeholders::_2, placeholders::_3);
	_fun_callbacks[ID_GET_FRIEND_RELATION_REQ] = std::bind(&LogicSystem::GetFriendRelation, this,
		placeholders::_1, placeholders::_2, placeholders::_3);
}

namespace {
// 登录和资料修改使用相同的缓存字段。MySQL 为准，缓存写入失败不撤销已经提交的修改。
Json::Value CacheProfile(const UserInfo& user) {
	Json::Value profile;
	profile["uid"] = user.uid;
	profile["name"] = user.name;
	profile["email"] = user.email;
	profile["lightchat_id"] = user.lightchat_id;
	profile["lightchat_id_updated_at"] = user.lightchat_id_updated_at;
	profile["lightchat_id_next_update_date"] = user.lightchat_id_next_update_date;
	profile["desc"] = user.desc;
	profile["sex"] = user.sex;
	profile["icon"] = user.icon;
	const auto bytes = profile.toStyledString();
	RedisMgr::GetInstance()->Set(USER_BASE_INFO + std::to_string(user.uid), bytes);
	RedisMgr::GetInstance()->Set(NAME_INFO + user.lightchat_id, bytes);
	return profile;
}

std::string ApplicationPage(int uid, std::int64_t after, const Json::Value* login = nullptr) {
	lightchat::ApplicationRows rows;
	const bool ok = MysqlMgr::GetInstance()->GetApplyList(uid, rows, after, lightchat::kApplicationsPerPage + 1);
	return lightchat::EncodeApplications(uid, after, ok ? &rows : nullptr, login);
}
}

void LogicSystem::LoginHandler(shared_ptr<CSession> session, int uid, const Json::Value& root) {
	uid = root["uid"].asInt();
	auto token = root["token"].asString();

	Json::Value  rtvalue;
	Defer defer([&rtvalue, session, uid]() {
		// 先绑定会话再读快照，让跨节点新申请可由 1011 补上。
		const auto reply = rtvalue["error"].asInt() == Success
			? ApplicationPage(uid, 0, &rtvalue) : rtvalue.toStyledString();
		session->Send(reply, MSG_CHAT_LOGIN_RSP);
	});

	//从redis获取用户token是否正确
	std::string uid_str = std::to_string(uid);
	std::string token_key = USERTOKENPREFIX + uid_str;
	std::string token_value = "";
	bool success = RedisMgr::GetInstance()->Get(token_key, token_value);
	rtvalue["error"] = lightchat::CheckTicket(success, token, token_value);
	if (rtvalue["error"].asInt() != Success) return;

	auto user_info = MysqlMgr::GetInstance()->GetUser(uid);
	if (!user_info) {
		rtvalue["error"] = UidInvalid;
		return;
	}
	rtvalue = CacheProfile(*user_info);
	rtvalue["error"] = Success;

	auto server_name = ConfigMgr::Inst().GetValue("SelfServer", "Name");
	{
		//此处添加分布式锁，让该线程独占登录
		//拼接用户ip对应的key
		auto lock_key = LOCK_PREFIX + uid_str;
		auto identifier = RedisMgr::GetInstance()->acquireLock(lock_key, LOCK_TIME_OUT, ACQUIRE_TIME_OUT);
		if (identifier.empty()) {
			rtvalue.clear();
			rtvalue["error"] = RPCFailed;
			return;
		}
		//利用defer解锁
		Defer defer2([this, identifier, lock_key]() {
			RedisMgr::GetInstance()->releaseLock(lock_key, identifier);
			});
		//此处判断该用户是否在别处或者本服务器登录

		std::string uid_ip_value = "";
		auto uid_ip_key = USERIPPREFIX + uid_str;
		bool b_ip = RedisMgr::GetInstance()->Get(uid_ip_key, uid_ip_value);
		//说明用户已经登录了，此处应该踢掉之前的用户登录状态
		if (b_ip) {
			//获取当前服务器ip信息
			auto& cfg = ConfigMgr::Inst();
			auto self_name = cfg["SelfServer"]["Name"];
			//如果之前登录的服务器和当前相同，则直接在本服务器踢掉
			if (uid_ip_value == self_name) {
				//查找旧有的连接
				auto old_session = UserMgr::GetInstance()->GetSession(uid);

				//此处应该发送踢人消息
				if (old_session) {
					old_session->NotifyOffline(uid);
					//清除旧的连接
					_p_server->ClearSession(old_session->GetSessionId());
				}

			}
			else {
				//如果不是本服务器，则通知grpc通知其他服务器踢掉
				//发送通知
				KickUserReq kick_req;
				kick_req.set_uid(uid);
				ChatGrpcClient::GetInstance()->NotifyKickUser(uid_ip_value, kick_req);
			}
		}

		const auto session_key = USER_SESSION_PREFIX + uid_str;
		if (!RedisMgr::GetInstance()->Set(uid_ip_key, server_name) ||
			!RedisMgr::GetInstance()->Set(session_key, session->GetSessionId()) ||
			!_p_server->BindSession(session, uid)) {
			RedisMgr::GetInstance()->Del(session_key);
			RedisMgr::GetInstance()->Del(uid_ip_key);
			rtvalue.clear();
			rtvalue["error"] = RPCFailed;
		}

	}

	// 先绑定再读取联系人。审批发生在登录期间时，快照或 1015 至少有一处能补上新好友。
	if (rtvalue["error"].asInt() != Success) return;
	//获取好友列表
	std::vector<std::shared_ptr<UserInfo>> friend_list;
	GetFriendList(uid, friend_list);
	for (auto& friend_ele : friend_list) {
		Json::Value obj;
		obj["name"] = friend_ele->name;
		obj["uid"] = friend_ele->uid;
		obj["icon"] = friend_ele->icon;
		obj["lightchat_id"] = friend_ele->lightchat_id;
		obj["sex"] = friend_ele->sex;
		obj["desc"] = friend_ele->desc;
		obj["remark"] = friend_ele->remark;
		obj["relation_active"] = MysqlMgr::GetInstance()->IsFriendActiveBothWays(uid, friend_ele->uid);
		rtvalue["friend_list"].append(obj);
	}
	return;
}

void LogicSystem::DealChatTextMsg(std::shared_ptr<CSession> session, int uid, const Json::Value& root) {

	auto touid = root["touid"].asInt();

	const Json::Value  arrays = root["text_array"];

	Json::Value  rtvalue;
	rtvalue["error"] = ErrorCodes::Success;

	rtvalue["fromuid"] = uid;
	rtvalue["touid"] = touid;
	auto thread_id = root["thread_id"].asInt();
	rtvalue["thread_id"] = thread_id;
	if (!MysqlMgr::GetInstance()->IsFriendActiveBothWays(uid, touid)) {
		rtvalue["error"] = ErrorCodes::FriendRelationInvalid;
		Defer relation_defer([this, &rtvalue, session]() {
			session->Send(rtvalue.toStyledString(), ID_TEXT_CHAT_MSG_RSP);
			});
		return;
	}
	// 单条失败可立即关联原消息，批量请求仍按整批失败处理。
	const auto reject = [&](ErrorCodes code) {
		rtvalue["error"] = code;
		if (arrays.size() == 1 && !arrays[0]["unique_id"].empty() &&
			arrays[0]["unique_id"].asString().size() <= 64)
			rtvalue["unique_id"] = arrays[0]["unique_id"];
		session->Send(rtvalue.toStyledString(), ID_TEXT_CHAT_MSG_RSP);
	};
	std::vector<ChatMessage> chat_datas;
	auto timestamp = getCurrentTimestamp();
	for (const auto& txt_obj : arrays) {
		auto content = txt_obj["content"].asString();
		auto unique_id = txt_obj["unique_id"].asString();
		lightchat::file::Description file;
		const auto kind = lightchat::file::Inspect(unique_id, content, file);
		if (kind == lightchat::file::Kind::Invalid) return reject(Error_Json);
		if (kind == lightchat::file::Kind::File) {
			std::string saved;
			if (!RedisMgr::GetInstance()->Get(lightchat::file::CompletionKey(unique_id), saved) ||
				saved != lightchat::file::Completion(uid, file.name, file.size)) return reject(LOAD_CHAT_FAILED);
		}
		chat_datas.push_back({0, thread_id, uid, touid, unique_id, content, timestamp, 2});
	}

	//插入数据库
	if (!MysqlMgr::GetInstance()->AddChatMsg(chat_datas)) {
		return reject(LOAD_CHAT_FAILED);
	}

	for (const auto& chat_data : chat_datas) {
		Json::Value  chat_msg;
		chat_msg["message_id"] = chat_data.message_id;
		chat_msg["unique_id"] = chat_data.unique_id;
		chat_msg["content"] = chat_data.content;
		lightchat::file::MarkFile(chat_msg, chat_data.unique_id, chat_data.content);
		chat_msg["status"] = chat_data.status;
		chat_msg["chat_time"] = chat_data.chat_time;
		rtvalue["chat_datas"].append(chat_msg);
	}

	Defer defer([this, &rtvalue, session]() {
		std::string return_str = rtvalue.toStyledString();
		session->Send(return_str, ID_TEXT_CHAT_MSG_RSP);
		});

	//查询redis 查找touid对应的server ip
	auto to_str = std::to_string(touid);
	auto to_ip_key = USERIPPREFIX + to_str;
	std::string to_ip_value = "";
	bool b_ip = RedisMgr::GetInstance()->Get(to_ip_key, to_ip_value);
	if (!b_ip) {
		return;
	}

	auto& cfg = ConfigMgr::Inst();
	auto self_name = cfg["SelfServer"]["Name"];
	//直接通知对方有认证通过消息
	if (to_ip_value == self_name) {
		auto session = UserMgr::GetInstance()->GetSession(touid);
		if (session) {
			//在内存中则直接发送通知对方
			std::string return_str = rtvalue.toStyledString();
			session->Send(return_str, ID_NOTIFY_TEXT_CHAT_MSG_REQ);
		}

		return ;
	}

	TextChatMsgReq text_msg_req;
	text_msg_req.set_fromuid(uid);
	text_msg_req.set_touid(touid);
	text_msg_req.set_thread_id(thread_id);
	for (const auto& chat_data : chat_datas) {
		auto *text_msg = text_msg_req.add_textmsgs();
		text_msg->set_unique_id(chat_data.unique_id);
		text_msg->set_msgcontent(chat_data.content);
		text_msg->set_msg_id(chat_data.message_id);
		text_msg->set_chat_time(chat_data.chat_time);
	}

	//发送通知 todo...
	ChatGrpcClient::GetInstance()->NotifyTextChatMsg(to_ip_value, text_msg_req, rtvalue);
}

void LogicSystem::HeartBeatHandler(std::shared_ptr<CSession> session, int uid, const Json::Value& root) {
	Json::Value  rtvalue;
	rtvalue["error"] = ErrorCodes::Success;
	session->Send(rtvalue.toStyledString(), ID_HEARTBEAT_RSP);
}

void LogicSystem::UpdateUserProfile(std::shared_ptr<CSession> session, int uid, const Json::Value& root) {
	ProfileUpdate changes;
	if (root.isMember("icon")) {
		const auto url = root["icon"].asString();
		std::string owner;
		if (!RedisMgr::GetInstance()->Get(lightchat::avatar::OwnerKey(url), owner) ||
			owner != std::to_string(uid)) {
			Json::Value denied;
			denied["error"] = UidInvalid;
			session->Send(denied.toStyledString(), ID_UPDATE_USER_PROFILE_RSP);
			return;
		}
		changes.icon = url;
	}
	if (root.isMember("name")) changes.name = lightchat::ProfileName(root["name"].asString());
	if (root.isMember("sex")) changes.sex = root["sex"].asInt();
	if (root.isMember("lightchat_id")) changes.lightchat_id = root["lightchat_id"].asString();
	ProfileResult result;
	const auto error = MysqlMgr::GetInstance()->UpdateUserProfile(uid, changes, result);
	Json::Value response;
	if (error == Success) {
		if (!result.previous_lightchat_id.empty()) {
			RedisMgr::GetInstance()->Del(NAME_INFO + result.previous_lightchat_id);
		}
		response = CacheProfile(result.user);
		response.removeMember("email");
	} else if (error == LightChatIdUpdateLimited) {
		response["lightchat_id_updated_at"] = result.user.lightchat_id_updated_at;
		response["lightchat_id_next_update_date"] = result.user.lightchat_id_next_update_date;
	}
	response["error"] = error;
	auto bytes = response.toStyledString();
	if (bytes.size() > lightchat::frame::kMaxBodySize) {
		response.removeMember("desc");
		if (!changes.icon) response.removeMember("icon");
		bytes = response.toStyledString();
	}
	session->Send(bytes, ID_UPDATE_USER_PROFILE_RSP);
}

void LogicSystem::LoadApplications(std::shared_ptr<CSession> session, int uid, const Json::Value& root) {
	const auto cursor = lightchat::ApplicationCursor(root["apply_cursor"]);
	session->Send(ApplicationPage(uid, cursor), ID_LOAD_APPLICATIONS_RSP);
}

bool LogicSystem::GetFriendList(int self_id, std::vector<std::shared_ptr<UserInfo>>& user_list) {
	//从mysql获取好友列表
	return MysqlMgr::GetInstance()->GetFriendList(self_id, user_list);
}

void LogicSystem::GetUserThreadsHandler(std::shared_ptr<CSession> session,
	int uid, const Json::Value& root)
{
	//从数据库加chat_threads记录
	int last_id = root["thread_id"].asInt();

	Json::Value  rtvalue;
	rtvalue["error"] = ErrorCodes::Success;
	rtvalue["uid"] = uid;
	Defer defer([this, &rtvalue, session]() {
		std::string return_str = rtvalue.toStyledString();
		session->Send(return_str, ID_LOAD_CHAT_THREAD_RSP);
		});

	std::vector<std::shared_ptr<ChatThreadInfo>> threads;

	int page_size = 10;
	bool load_more = false;
	int next_last_id = 0;
	bool res = GetUserThreads(uid, last_id, page_size, threads, load_more, next_last_id);
	if (!res) {
		rtvalue["error"] = ErrorCodes::UidInvalid;
		return;
	}

	rtvalue["load_more"] = load_more;
	rtvalue["next_last_id"] = (int)next_last_id;
	//整理threads数据写入json返回
	for (auto& thread : threads) {
		Json::Value thread_value;
		thread_value["thread_id"] = int(thread->_thread_id);
		thread_value["type"] = thread->_type;
		thread_value["user1_id"] = thread->_user1_id;
		thread_value["user2_id"] = thread->_user2_id;
		thread_value["unread_count"] = thread->_unread_count;
		thread_value["latest_message_id"] = thread->_latest_message_id;
		rtvalue["threads"].append(thread_value);
	}
}

bool LogicSystem::GetUserThreads(int64_t userId,
	int64_t lastId,
	int      pageSize,
	std::vector<std::shared_ptr<ChatThreadInfo>>& threads,
	bool& loadMore,
	int& nextLastId)
{
	return MysqlMgr::GetInstance()->GetUserThreads(userId, lastId, pageSize,
		threads, loadMore, nextLastId);
}

void LogicSystem::CreatePrivateChat(std::shared_ptr<CSession> session, int uid, const Json::Value& root)
{
	auto other_id = root["other_id"].asInt();

	Json::Value  rtvalue;
	rtvalue["error"] = ErrorCodes::Success;
	rtvalue["uid"] = uid;
	rtvalue["other_id"] = other_id;

	Defer defer([this, &rtvalue, session]() {
		std::string return_str = rtvalue.toStyledString();
		session->Send(return_str, ID_CREATE_PRIVATE_CHAT_RSP);
		});

	int thread_id = 0;
	bool res = MysqlMgr::GetInstance()->CreatePrivateChat(uid, other_id, thread_id);
	if (!res) {
		rtvalue["error"] = ErrorCodes::FriendRelationInvalid;
		return;
	}

	rtvalue["thread_id"] = thread_id;
}

void LogicSystem::LoadChatMsg(std::shared_ptr<CSession> session,
	int uid, const Json::Value& root) {

	auto thread_id = root["thread_id"].asInt();
	auto message_id = root["message_id"].asInt();

	const auto page = MysqlMgr::GetInstance()->LoadChatMsg(thread_id, message_id, 10);
	session->Send(lightchat::EncodeHistory(thread_id, uid, page.get()), ID_LOAD_CHAT_MSG_RSP);
}

void LogicSystem::MarkThreadRead(std::shared_ptr<CSession> session,
	int uid, const Json::Value& root) {
	Json::Value rtvalue;
	rtvalue["error"] = ErrorCodes::Success;

	Defer defer([&rtvalue, session]() {
		session->Send(rtvalue.toStyledString(), ID_MARK_THREAD_READ_RSP);
		});

	auto thread_id = root["thread_id"].asInt();
	auto last_read_message_id = root["last_read_message_id"].asInt();
	rtvalue["uid"] = uid;
	rtvalue["thread_id"] = thread_id;
	rtvalue["last_read_message_id"] = last_read_message_id;

	bool res = MysqlMgr::GetInstance()->MarkThreadRead(uid, thread_id, last_read_message_id);
	if (!res) {
		rtvalue["error"] = ErrorCodes::LOAD_CHAT_FAILED;
		return;
	}
}

void LogicSystem::SearchUser(std::shared_ptr<CSession> session, int uid, const Json::Value& root) {
	SearchResult target;
	const auto error = MysqlMgr::GetInstance()->SearchUser(uid, root["uid"].asString(), target);
	Json::Value response;
	response["error"] = error;
	if (error == Success) {
		response["uid"] = target.uid;
		response["name"] = target.name;
		response["lightchat_id"] = target.lightchat_id;
		response["sex"] = target.sex;
		response["relation_active"] = target.relation_active;
	}
	session->Send(response.toStyledString(), ID_SEARCH_USER_RSP);
}

void LogicSystem::ApplyFriend(std::shared_ptr<CSession> session, int uid, const Json::Value& root) {
	const auto target = root["touid"].asInt();
	const auto message = lightchat::FriendText(root["applyname"].asString());
	const auto remark = lightchat::FriendText(root["remark"].asString());
	const auto error = message.empty() || remark.empty() ? UidInvalid :
		MysqlMgr::GetInstance()->ApplyFriend(uid, target, message, remark);
	Json::Value response;
	response["error"] = error;
	session->Send(response.toStyledString(), ID_ADD_FRIEND_RSP);
	if (error != Success) return;

	std::string node;
	if (!RedisMgr::GetInstance()->Get(USERIPPREFIX + std::to_string(target), node)) return;
	if (node == ConfigMgr::Inst()["SelfServer"]["Name"]) {
		UserMgr::GetInstance()->NotifyAddFriend(uid, target);
	} else {
		ChatGrpcClient::GetInstance()->NotifyAddFriend(node, uid, target);
	}
}

void LogicSystem::ApproveFriend(std::shared_ptr<CSession> session, int uid, const Json::Value& root) {
	const auto remark = lightchat::FriendText(root["remark"].asString());
	FriendApproval result;
	const auto error = remark.empty() ? UidInvalid :
		MysqlMgr::GetInstance()->ApproveFriend(uid, root["touid"].asInt(), remark, result);
	if (error == Success) {
		session->Send(lightchat::EncodeApproval(result), ID_AUTH_FRIEND_RSP);
		const int applicant = result.peer.uid;
		std::string node;
		if (!RedisMgr::GetInstance()->Get(USERIPPREFIX + std::to_string(applicant), node)) return;
		const ApprovalRef ref{uid, applicant, result.thread_id,
			result.messages.size() == 2 ? result.messages.front().message_id : 0,
			result.messages.back().message_id};
		if (node == ConfigMgr::Inst()["SelfServer"]["Name"]) {
			UserMgr::GetInstance()->NotifyAuthFriend(ref);
		} else {
			ChatGrpcClient::GetInstance()->NotifyAuthFriend(node, ref);
		}
		return;
	}
	Json::Value response;
	response["error"] = error;
	session->Send(response.toStyledString(), ID_AUTH_FRIEND_RSP);
}

void LogicSystem::UpdateFriendRemark(std::shared_ptr<CSession> session, int uid, const Json::Value& root) {
	const auto friend_id = root["friend_id"].asInt();
	const auto remark = lightchat::FriendText(root["remark"].asString());
	const auto error = remark.empty() ? UidInvalid :
		MysqlMgr::GetInstance()->UpdateFriendRemark(uid, friend_id, remark);
	Json::Value response;
	response["uid"] = uid;
	response["friend_id"] = friend_id;
	response["error"] = error;
	if (error == Success) response["remark"] = remark;
	session->Send(response.toStyledString(), ID_UPDATE_FRIEND_REMARK_RSP);
}

void LogicSystem::DeleteFriend(std::shared_ptr<CSession> session, int uid, const Json::Value& root) {
	const auto friend_id = root["friend_id"].asInt();
	Json::Value response;
	response["uid"] = uid;
	response["friend_id"] = friend_id;
	response["error"] = MysqlMgr::GetInstance()->DeleteFriend(uid, friend_id);
	session->Send(response.toStyledString(), ID_DELETE_FRIEND_RSP);
}

void LogicSystem::GetFriendRelation(std::shared_ptr<CSession> session,
	int uid, const Json::Value& root) {
	Json::Value rtvalue;
	rtvalue["error"] = ErrorCodes::Success;

	Defer defer([&rtvalue, session]() {
		session->Send(rtvalue.toStyledString(), ID_GET_FRIEND_RELATION_RSP);
		});

	auto friend_id = root["friend_id"].asInt();
	rtvalue["uid"] = uid;
	rtvalue["friend_id"] = friend_id;

	rtvalue["relation_active"] = MysqlMgr::GetInstance()->IsFriendActiveBothWays(uid, friend_id);
	if (!rtvalue["relation_active"].asBool()) return;
	auto friend_info = MysqlMgr::GetInstance()->GetUser(friend_id);
	if (friend_info != nullptr) {
		rtvalue["name"] = friend_info->name;
		rtvalue["lightchat_id"] = friend_info->lightchat_id;
		rtvalue["desc"] = friend_info->desc;
		rtvalue["sex"] = friend_info->sex;
		rtvalue["icon"] = friend_info->icon;
	}
}
