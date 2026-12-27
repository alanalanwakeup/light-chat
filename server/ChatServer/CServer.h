#pragma once
#include <boost/asio.hpp>
#include "CSession.h"
#include "LoginCount.h"
#include <memory.h>
#include <map>
#include <mutex>
#include <boost/asio/steady_timer.hpp>

using boost::asio::ip::tcp;
class CServer:public std::enable_shared_from_this<CServer>
{
public:
	CServer(boost::asio::io_context& io_context, unsigned short port);
	~CServer();
	bool BindSession(const std::shared_ptr<CSession>& session, int uid);
	void ClearSession(std::string, bool update_count = true);
	//根据uid获取session
	shared_ptr<CSession> GetSession(std::string);
	bool CheckValid(std::string);
	void on_timer(const boost::system::error_code& ec);
	void StartTimer();
	void StopTimer();
private:
	void HandleAccept(shared_ptr<CSession>, const boost::system::error_code & error);
	void StartAccept();
	void UpdateLoginCount(lightchat::LoginCountUpdate update);
	boost::asio::io_context &_io_context;
	unsigned short _port;
	tcp::acceptor _acceptor;
	std::map<std::string, shared_ptr<CSession>> _sessions;
	std::mutex _mutex;
	boost::asio::steady_timer _timer;
};
