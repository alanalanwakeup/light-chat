#include <sstream>
#include <vector>
#include "ChatGrpcClient.h"
#include "data.h"
#include "ChatRpcAddress.h"
#include "ConfigMgr.h"

ChatGrpcClient::ChatGrpcClient()
{
	auto& cfg = ConfigMgr::Inst();
	auto server_list = cfg["PeerServer"]["Servers"];

	std::vector<std::string> words;

	std::stringstream ss(server_list);
	std::string word;

	while (std::getline(ss, word, ',')) {
		words.push_back(word);
	}

	for (auto& word : words) {
		auto peer = cfg[word];
		if (peer["Name"].empty()) {
			continue;
		}
		const auto address = lightchat::ChatRpcAddress(peer["Host"], peer["Port"], peer["RPCSocket"]);
		_pools[peer["Name"]] = std::make_unique<ChatConPool>(5, address);
	}

}

void ChatGrpcClient::NotifyAddFriend(const std::string& node, int from, int to) {
	auto peer = _pools.find(node);
	if (peer == _pools.end()) return;
	auto& pool = peer->second;
	auto stub = pool->getConnection();
	if (!stub) return;
	Defer release([&]() { pool->returnConnection(std::move(stub)); });

	message::AddFriendReq request;
	request.set_applyuid(from);
	request.set_touid(to);
	message::AddFriendRsp reply;
	ClientContext context;
	context.set_deadline(std::chrono::system_clock::now() + std::chrono::seconds(2));
	// 申请已经提交。通知失败时由下次登录补取，不自动重试。
	stub->NotifyAddFriend(&context, request, &reply);
}

void ChatGrpcClient::NotifyAuthFriend(const std::string& node, const ApprovalRef& ref) {
	auto peer = _pools.find(node);
	if (peer == _pools.end()) return;
	auto& pool = peer->second;
	auto stub = pool->getConnection();
	if (!stub) return;
	Defer release([&]() { pool->returnConnection(std::move(stub)); });

	message::AuthFriendReq request;
	request.set_fromuid(ref.approver);
	request.set_touid(ref.applicant);
	// 沿用原 RPC 的消息编号和会话编号。备注、正文和时间均由接收节点读库。
	for (const int id : {ref.introduction_id, ref.confirmation_id}) {
		if (!id) continue;
		auto* message = request.add_textmsgs();
		message->set_thread_id(ref.thread_id);
		message->set_msg_id(id);
	}
	message::AuthFriendRsp reply;
	ClientContext context;
	context.set_deadline(std::chrono::system_clock::now() + std::chrono::seconds(2));
	stub->NotifyAuthFriend(&context, request, &reply);
}

TextChatMsgRsp ChatGrpcClient::NotifyTextChatMsg(std::string server_ip,
	const TextChatMsgReq& req, const Json::Value& rtvalue) {

	TextChatMsgRsp rsp;
	rsp.set_error(ErrorCodes::Success);

	Defer defer([&rsp, &req]() {
		rsp.set_fromuid(req.fromuid());
		rsp.set_touid(req.touid());
		for (const auto& text_data : req.textmsgs()) {
			TextChatData* new_msg = rsp.add_textmsgs();
			new_msg->set_unique_id(text_data.unique_id());
			new_msg->set_msgcontent(text_data.msgcontent());
		}

		});

	auto find_iter = _pools.find(server_ip);
	if (find_iter == _pools.end()) {
		return rsp;
	}

	auto& pool = find_iter->second;
	ClientContext context;
	context.set_deadline(std::chrono::system_clock::now() + std::chrono::seconds(8));
	auto stub = pool->getConnection();
	Status status = stub->NotifyTextChatMsg(&context, req, &rsp);
	Defer defercon([&stub, this, &pool]() {
		pool->returnConnection(std::move(stub));
		});

	if (!status.ok()) {
		rsp.set_error(ErrorCodes::RPCFailed);
		return rsp;
	}

	return rsp;
}

KickUserRsp ChatGrpcClient::NotifyKickUser(std::string server_ip, const KickUserReq& req)
{
	KickUserRsp rsp;
	Defer defer([&rsp, &req]() {
		rsp.set_error(ErrorCodes::Success);
		rsp.set_uid(req.uid());
		});

	auto find_iter = _pools.find(server_ip);
	if (find_iter == _pools.end()) {
		return rsp;
	}

	auto& pool = find_iter->second;
	ClientContext context;
	context.set_deadline(std::chrono::system_clock::now() + std::chrono::seconds(8));
	auto stub = pool->getConnection();
	Defer defercon([&stub, this, &pool]() {
		pool->returnConnection(std::move(stub));
		});
	Status status = stub->NotifyKickUser(&context, req, &rsp);

	if (!status.ok()) {
		rsp.set_error(ErrorCodes::RPCFailed);
		return rsp;
	}

	return rsp;
}
