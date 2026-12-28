#include "ChatServiceImpl.h"
#include "FileMessage.h"
#include "UserMgr.h"
#include "MysqlMgr.h"
#include "CSession.h"
#include <json/json.h>
#include <json/value.h>
#include <json/reader.h>

ChatServiceImpl::ChatServiceImpl()
{

}

Status ChatServiceImpl::NotifyAddFriend(ServerContext* context,
	const message::AddFriendReq* request, message::AddFriendRsp* reply) {
	reply->set_applyuid(request->applyuid());
	reply->set_touid(request->touid());
	const bool notified = UserMgr::GetInstance()->NotifyAddFriend(request->applyuid(), request->touid());
	reply->set_error(notified ? Success : RPCFailed);
	return Status::OK;
}

Status ChatServiceImpl::NotifyAuthFriend(ServerContext* context,
	const message::AuthFriendReq* request, message::AuthFriendRsp* reply) {
	reply->set_fromuid(request->fromuid());
	reply->set_touid(request->touid());
	reply->set_error(FriendRelationInvalid);
	const int count = request->textmsgs_size();
	if (count != 1 && count != 2) return Status::OK;
	const auto& first = request->textmsgs(0);
	const auto& last = request->textmsgs(count - 1);
	if (first.thread_id() != last.thread_id() || first.msg_id() <= 0) return Status::OK;
	const ApprovalRef ref{request->fromuid(), request->touid(), last.thread_id(),
		count == 2 ? first.msg_id() : 0, last.msg_id()};
	reply->set_error(UserMgr::GetInstance()->NotifyAuthFriend(ref) ? Success : RPCFailed);
	return Status::OK;
}

Status ChatServiceImpl::NotifyTextChatMsg(::grpc::ServerContext* context,
	const TextChatMsgReq* request, TextChatMsgRsp* reply) {
	//查找用户是否在本服务器
	auto touid = request->touid();
	auto from = request->fromuid();
	if (from <= 0 || touid <= 0 || MysqlMgr::GetInstance()->PrivatePeer(request->thread_id(), from) != touid) {
		reply->set_error(ErrorCodes::FriendRelationInvalid);
		return Status::OK;
	}
	auto session = UserMgr::GetInstance()->GetSession(touid);
	reply->set_error(ErrorCodes::Success);

	//用户不在内存中则直接返回
	if (session == nullptr) {
		return Status::OK;
	}

	//在内存中则直接发送通知对方
	Json::Value  rtvalue;
	rtvalue["error"] = ErrorCodes::Success;
	rtvalue["fromuid"] = request->fromuid();
	rtvalue["touid"] = request->touid();
	rtvalue["thread_id"] = request->thread_id();
	//将聊天数据组织为数组
	Json::Value text_array;
	for (auto& msg : request->textmsgs()) {
		Json::Value element;
		element["content"] = msg.msgcontent();
		lightchat::file::MarkFile(element, msg.unique_id(), msg.msgcontent());
		element["unique_id"] = msg.unique_id();
		element["message_id"] = msg.msg_id();
		element["chat_time"] = msg.chat_time();
		element["status"] = 2;
		text_array.append(element);
	}
	rtvalue["chat_datas"] = text_array;

	std::string return_str = rtvalue.toStyledString();

	session->Send(return_str, ID_NOTIFY_TEXT_CHAT_MSG_REQ);
	return Status::OK;
}

Status ChatServiceImpl::NotifyKickUser(::grpc::ServerContext* context,
	const KickUserReq* request, KickUserRsp* reply)
{
	//查找用户是否在本服务器
	auto uid = request->uid();
	auto session = UserMgr::GetInstance()->GetSession(uid);

	Defer defer([request, reply]() {
		reply->set_error(ErrorCodes::Success);
		reply->set_uid(request->uid());
		});

	//用户不在内存中则直接返回
	if (session == nullptr) {
		return Status::OK;
	}

	//在内存中则直接发送通知对方
	session->NotifyOffline(uid);
	//清除旧的连接
	if (_p_server) {
		_p_server->ClearSession(session->GetSessionId());
	}

	return Status::OK;
}

void ChatServiceImpl::RegisterServer(std::shared_ptr<CServer> pServer)
{
	_p_server = pServer;
}
