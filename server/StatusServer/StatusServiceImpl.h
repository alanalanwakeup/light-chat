#pragma once
#include <grpcpp/grpcpp.h>
#include "message.grpc.pb.h"
#include <mutex>
#include <unordered_map>
#include <vector>

using grpc::Server;
using grpc::ServerBuilder;
using grpc::ServerContext;
using grpc::Status;
using message::GetChatServerReq;
using message::GetChatServerRsp;
using message::LoginReq;
using message::LoginRsp;
using message::StatusService;

struct ChatServer {
	std::string host;
	std::string port;
	std::string name;
	int con_count;
};
class StatusServiceImpl final : public StatusService::Service
{
public:
	StatusServiceImpl();
	Status GetChatServer(ServerContext* context, const GetChatServerReq* request,
		GetChatServerRsp* reply) override;
	Status Login(ServerContext* context, const LoginReq* request,
		LoginRsp* reply) override;
private:
	bool insertToken(int uid, std::string token);
	bool getChatServer(ChatServer& server);
	std::unordered_map<std::string, ChatServer> _servers;
	std::vector<std::string> _server_order;
	size_t _next_server_index;
	std::mutex _server_mtx;
	std::unordered_map<int, std::string> _tokens;
	std::mutex _token_mtx;
};
