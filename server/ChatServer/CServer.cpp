#include "CServer.h"
#include <iostream>
#include "AsioIOServicePool.h"
#include "UserMgr.h"
#include "RedisMgr.h"
#include "ConfigMgr.h"

CServer::CServer(boost::asio::io_context& io_context, unsigned short port):_io_context(io_context), _port(port),
_acceptor(io_context, tcp::endpoint(boost::asio::ip::make_address(ConfigMgr::Inst()["SelfServer"]["Host"]), port)), _timer(_io_context, std::chrono::seconds(60))
{
	cout << "Server start success, listen on port : " << _port << endl;

	StartAccept();
}

CServer::~CServer() {
	cout << "Server destruct listen on port : " << _port << endl;

}

void CServer::HandleAccept(shared_ptr<CSession> new_session, const boost::system::error_code& error){
	if (!error) {
		{
			lock_guard<mutex> lock(_mutex);
			_sessions.emplace(new_session->GetSessionId(), new_session);
		}
		new_session->Start();
	}
	else {
		cout << "session accept failed, error is " << error.message() << endl;
	}

	StartAccept();
}

void CServer::StartAccept() {
	auto &io_context = AsioIOServicePool::GetInstance()->GetIOService();
	shared_ptr<CSession> new_session = make_shared<CSession>(io_context, this);
	_acceptor.async_accept(new_session->GetSocket(), std::bind(&CServer::HandleAccept, this, new_session, placeholders::_1));
}

bool CServer::BindSession(const std::shared_ptr<CSession>& session, int uid) {
	lock_guard<mutex> lock(_mutex);
	if (session->IsClosed() || !_sessions.count(session->GetSessionId()) || session->GetUserId()) {
		return false;
	}
	session->SetUserId(uid);
	UserMgr::GetInstance()->SetUserSession(uid, session);
	return true;
}

//根据session 的id删除session，并移除用户和session的关联
void CServer::ClearSession(std::string session_id, bool update_count) {
	std::shared_ptr<CSession> session = nullptr;
	{
		lock_guard<mutex> lock(_mutex);
		auto iter = _sessions.find(session_id);
		if (iter == _sessions.end()) {
			return;
		}
		session = iter->second;
		_sessions.erase(iter);
	}

	auto uid = session->GetUserId();
	if (uid > 0) {
		session->SetUserId(0);
		UserMgr::GetInstance()->RmvUserSession(uid, session_id);
		if (update_count) {
			auto& cfg = ConfigMgr::Inst();
			auto self_name = cfg["SelfServer"]["Name"];
			RedisMgr::GetInstance()->DecreaseCount(self_name);
		}
	}

}

//根据用户获取session
shared_ptr<CSession> CServer::GetSession(std::string uuid) {
	lock_guard<mutex> lock(_mutex);
	auto it = _sessions.find(uuid);
	if (it != _sessions.end()) {
		return it->second;
	}
	return nullptr;
}

bool CServer::CheckValid(std::string uuid)
{
	lock_guard<mutex> lock(_mutex);
	auto it = _sessions.find(uuid);
	if (it != _sessions.end()) {
		return true;
	}
	return false;
}

void CServer::on_timer(const boost::system::error_code& ec) {
	if (ec) {
		std::cout << "timer error: " << ec.message() << std::endl;
		return;
	}
	std::vector<std::shared_ptr<CSession>> _expired_sessions;
	int session_count = 0;
	//此处加锁遍历session
	std::map<std::string, shared_ptr<CSession>> sessions_copy;
	{
		lock_guard<mutex> lock(_mutex);
		sessions_copy = _sessions;
	}

	time_t now = std::time(nullptr);
	for (auto iter = sessions_copy.begin(); iter != sessions_copy.end(); iter++) {
		auto b_expired = iter->second->IsHeartbeatExpired(now);
		if (b_expired) {
			//收集过期信息
			_expired_sessions.push_back(iter->second);
			continue;
		}
		if (iter->second->GetUserId() > 0) {
			session_count++;
		}
	}

	//设置session数量
	auto& cfg = ConfigMgr::Inst();
	auto self_name = cfg["SelfServer"]["Name"];
	auto count_str = std::to_string(session_count);
	auto lock_key = LOCK_COUNT;
	auto identifier = RedisMgr::GetInstance()->acquireLock(lock_key, LOCK_TIME_OUT, ACQUIRE_TIME_OUT);
	Defer defer_count([identifier, lock_key]() {
		RedisMgr::GetInstance()->releaseLock(lock_key, identifier);
		});
	if (!identifier.empty()) {
		RedisMgr::GetInstance()->HSet(LOGIN_COUNT, self_name, count_str);
	}

	//处理过期session, 单独提出，防止死锁
	for (auto &session : _expired_sessions) {
		session->DealExceptionSession(false);
		//关闭socket, 其实这里也会触发async_read的错误处理
		session->Close();
	}

	//再次设置，下一个60s检测
	_timer.expires_after(std::chrono::seconds(60));
	_timer.async_wait([this](boost::system::error_code ec) {
		on_timer(ec);
	});
}

void CServer::StartTimer()
{
	//启动定时器
	auto self(shared_from_this());
	_timer.async_wait([self](boost::system::error_code ec) {
		self->on_timer(ec);
		});
}

void CServer::StopTimer()
{
	_timer.cancel();
}
