#include "CServer.h"
#include "ConfigMgr.h"
#include <iostream>
#include "HttpConnection.h"
#include "AsioIOServicePool.h"

static net::ip::address ListenAddress() {
	const auto host = ConfigMgr::Inst()["GateServer"]["Host"];
	return host.empty() ? net::ip::address_v4::loopback() : net::ip::make_address(host);
}

CServer::CServer(boost::asio::io_context& ioc, unsigned short& port) :_ioc(ioc),
_acceptor(ioc, tcp::endpoint(ListenAddress(), port)) {

}

void CServer::Start()
{
	auto self = shared_from_this();
	auto& io_context = AsioIOServicePool::GetInstance()->GetIOService();
	std::shared_ptr<HttpConnection> new_con = std::make_shared<HttpConnection>(io_context);
	_acceptor.async_accept(new_con->GetSocket(), [self, new_con](beast::error_code ec) {
		try {
			//出错则放弃这个连接，继续监听新链接
			if (ec) {
				self->Start();
				return;
			}

			//处理新链接，创建HpptConnection类管理新连接
			new_con->Start();
			//继续监听
			self->Start();
		}
		catch (std::exception& exp) {
			std::cout << "Operation failed" << std::endl;
			self->Start();
		}
	});
}
