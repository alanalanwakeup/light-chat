#include "StatusServiceImpl.h"
#include "ConfigMgr.h"
#include "const.h"
#include "RedisMgr.h"
#include <climits>
#include <exception>
#include <sstream>

std::string generate_unique_string() {
	// 创建UUID对象
	boost::uuids::uuid uuid = boost::uuids::random_generator()();

	// 将UUID转换为字符串
	std::string unique_string = to_string(uuid);

	return unique_string;
}

Status StatusServiceImpl::GetChatServer(ServerContext* context, const GetChatServerReq* request, GetChatServerRsp* reply)
{
	ChatServer server;
	if (request->uid() <= 0 || !getChatServer(server)) {
		reply->set_error(ErrorCodes::RPCFailed);
		return Status::OK;
	}
	const auto token = generate_unique_string();
	if (!insertToken(request->uid(), token)) {
		reply->set_error(ErrorCodes::RPCFailed);
		return Status::OK;
	}
	reply->set_host(server.host);
	reply->set_port(server.port);
	reply->set_error(ErrorCodes::Success);
	reply->set_token(token);
	return Status::OK;
}

StatusServiceImpl::StatusServiceImpl(): _next_server_index(0)
{
	auto& cfg = ConfigMgr::Inst();
	auto server_list = cfg["chatservers"]["Name"];

	std::vector<std::string> words;

	std::stringstream ss(server_list);
	std::string word;

	while (std::getline(ss, word, ',')) {
		words.push_back(word);
	}

	for (auto& word : words) {
		if (cfg[word]["Name"].empty()) {
			continue;
		}

		ChatServer server;
		server.port = cfg[word]["Port"];
		server.host = cfg[word]["Host"];
		server.name = cfg[word]["Name"];
		server.con_count = 0;
		_servers[server.name] = server;
		_server_order.push_back(server.name);
	}

}

bool StatusServiceImpl::getChatServer(ChatServer& selected) {
	std::lock_guard<std::mutex> guard(_server_mtx);
	if (_server_order.empty()) {
		return false;
	}

	auto lock_key = LOCK_COUNT;
	auto identifier = RedisMgr::GetInstance()->acquireLock(lock_key, LOCK_TIME_OUT, ACQUIRE_TIME_OUT);
	Defer defer([identifier, lock_key]() {
		RedisMgr::GetInstance()->releaseLock(lock_key, identifier);
		});

	if (identifier.empty()) {
		return false;
	}

	int min_count = INT_MAX;
	std::vector<size_t> candidates;
	for (size_t i = 0; i < _server_order.size(); ++i) {
		auto server_iter = _servers.find(_server_order[i]);
		if (server_iter == _servers.end()) {
			continue;
		}

		auto count_str = RedisMgr::GetInstance()->HGet(LOGIN_COUNT, server_iter->second.name);
		if (count_str.empty()) {
			continue;
		}

		int count = 0;
		try {
			count = std::stoi(count_str);
		}
		catch (std::exception&) {
			continue;
		}

		if (count < 0) {
			continue;
		}

		if (count < min_count) {
			min_count = count;
			candidates.clear();
			candidates.push_back(i);
		}
		else if (count == min_count) {
			candidates.push_back(i);
		}
	}

	if (candidates.empty()) {
		return false;
	}

	size_t selected_index = candidates.front();
	for (auto candidate : candidates) {
		if (candidate >= _next_server_index) {
			selected_index = candidate;
			break;
		}
	}

	auto server_iter = _servers.find(_server_order[selected_index]);
	if (server_iter == _servers.end()) {
		return false;
	}

	long long reserved_count = 0;
	if (!RedisMgr::GetInstance()->HIncrBy(LOGIN_COUNT, server_iter->second.name, 1, reserved_count)) {
		return false;
	}

	selected = server_iter->second;
	selected.con_count = static_cast<int>(reserved_count);
	_next_server_index = (selected_index + 1) % _server_order.size();
	return true;
}

Status StatusServiceImpl::Login(ServerContext* context, const LoginReq* request, LoginRsp* reply)
{
	auto uid = request->uid();
	auto token = request->token();

	std::string uid_str = std::to_string(uid);
	std::string token_key = USERTOKENPREFIX + uid_str;
	std::string token_value = "";
	bool success = RedisMgr::GetInstance()->Get(token_key, token_value);
	if (!success) {
	reply->set_error(ErrorCodes::UidInvalid);
		return Status::OK;
	}

	if (token.empty() || token_value != token) {
		reply->set_error(ErrorCodes::TokenInvalid);
		return Status::OK;
	}
	reply->set_error(ErrorCodes::Success);
	reply->set_uid(uid);
	reply->set_token(token);
	return Status::OK;
}

bool StatusServiceImpl::insertToken(int uid, std::string token)
{
	std::string uid_str = std::to_string(uid);
	std::string token_key = USERTOKENPREFIX + uid_str;
	return RedisMgr::GetInstance()->Set(token_key, token);
}
