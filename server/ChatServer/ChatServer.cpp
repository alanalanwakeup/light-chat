#include "LogicSystem.h"
#include <csignal>
#include <thread>
#include <mutex>
#include "AsioIOServicePool.h"
#include "CServer.h"
#include "ConfigMgr.h"
#include "RedisMgr.h"
#include "ChatServiceImpl.h"
#include <memory>

using namespace std;

int main()
{
	auto& cfg = ConfigMgr::Inst();
	auto server_name = cfg["SelfServer"]["Name"];
	try {
		auto pool = AsioIOServicePool::GetInstance();
		//将登录数设置为0
		RedisMgr::GetInstance()->InitCount(server_name);

		//定义一个GrpcServer

		boost::asio::io_context  io_context;
		auto port_str = cfg["SelfServer"]["Port"];
		auto chat_server = std::make_shared<CServer>(io_context, atoi(port_str.c_str()));
		LogicSystem::GetInstance()->SetServer(chat_server);
		chat_server->StartTimer();

		const auto rpc_socket = cfg["SelfServer"]["RPCSocket"];
		const auto server_address = rpc_socket.empty()
			? cfg["SelfServer"]["Host"] + ":" + cfg["SelfServer"]["RPCPort"]
			: "unix:" + rpc_socket;
		ChatServiceImpl service;
		service.RegisterServer(chat_server);
		grpc::ServerBuilder builder;
		// 监听端口和添加服务
		builder.AddListeningPort(server_address, grpc::InsecureServerCredentials());
		builder.RegisterService(&service);
		// 构建并启动gRPC服务器
		std::unique_ptr<grpc::Server> server(builder.BuildAndStart());
		if (!server) throw std::runtime_error("RPC startup failed");
		std::cout << "ChatServer ready" << std::endl;

		//单独启动一个线程处理grpc服务
		std::thread  grpc_server_thread([&server]() {
			server->Wait();
			});

		boost::asio::signal_set signals(io_context, SIGINT, SIGTERM);
		signals.async_wait([&io_context, pool, &server](auto, auto) {
			io_context.stop();
			pool->Stop();
			server->Shutdown();
			});
		io_context.run();
		grpc_server_thread.join();
		LogicSystem::GetInstance()->Stop();
		RedisMgr::GetInstance()->DelCount(server_name);
		RedisMgr::GetInstance()->Close();
	}
	catch (std::exception& e) {
		std::cerr << "Operation failed" << endl;
		RedisMgr::GetInstance()->DelCount(server_name);
		RedisMgr::GetInstance()->Close();
		return EXIT_FAILURE;
	}

}
