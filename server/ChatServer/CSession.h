#pragma once
#include <boost/asio.hpp>
#include <boost/uuid/uuid_io.hpp>
#include <boost/uuid/uuid_generators.hpp>
#include <ctime>
#include <queue>
#include <mutex>
#include <memory>
#include <atomic>
#include "const.h"
#include "TcpFrame.h"
using namespace std;

using tcp = boost::asio::ip::tcp;       // from <boost/asio/ip/tcp.hpp>

class CServer;
class LogicSystem;

class CSession: public std::enable_shared_from_this<CSession>
{
public:
	CSession(boost::asio::io_context& io_context, CServer* server);
	~CSession();
	tcp::socket& GetSocket();
	std::string& GetSessionId();
	void SetUserId(int uid);
	bool IsClosed() const { return _b_close.load(); }
	int GetUserId();
	void Start();
	void Send(std::string_view msg, std::uint16_t msgid);
	void Close();
	std::shared_ptr<CSession> SharedSelf();
	void NotifyOffline(int uid);
	//判断心跳是否过期
	bool IsHeartbeatExpired(std::time_t& now);
	//更新心跳
	void UpdateHeartbeat();
	//处理异常连接
	void DealExceptionSession(bool update_count = true);
private:
	void AsyncReadHead();
	void AsyncReadBody(lightchat::frame::Header header);
	void WriteNext();
	void asyncReadFull(std::size_t maxLength, std::function<void(const boost::system::error_code& , std::size_t)> handler);
	void asyncReadLen(std::size_t  read_len, std::size_t total_len,
		std::function<void(const boost::system::error_code&, std::size_t)> handler);

	void HandleWrite(const boost::system::error_code& error);
	tcp::socket _socket;
	std::string _session_id;
	char _data[lightchat::frame::kMaxBodySize];
	CServer* _server;
	std::atomic_bool _b_close;
	std::queue<std::shared_ptr<const std::string>> _send_que;
	std::mutex _send_lock;
	std::atomic<int> _user_uid;
	//记录上次接受数据的时间
	std::atomic<time_t> _last_heartbeat;
	//session 锁
	std::mutex _session_mtx;
};

class LogicNode {
	friend class LogicSystem;
public:
	LogicNode(shared_ptr<CSession> session, short id, std::string_view body);
private:
	shared_ptr<CSession> _session;
	short _msg_id;
	std::string _body;
};
