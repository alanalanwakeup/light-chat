#include "CSession.h"
#include "CServer.h"
#include <iostream>
#include <utility>
#include <json/json.h>
#include <json/value.h>
#include <json/reader.h>
#include "LogicSystem.h"
#include "RedisMgr.h"
#include "ConfigMgr.h"

CSession::CSession(boost::asio::io_context& io_context, CServer* server):
	_socket(io_context), _server(server), _b_close(false), _user_uid(0){
	boost::uuids::uuid  a_uuid = boost::uuids::random_generator()();
	_session_id = boost::uuids::to_string(a_uuid);
	_last_heartbeat = std::time(nullptr);
}
CSession::~CSession() {
	std::cout << "~CSession destruct" << endl;
}

tcp::socket& CSession::GetSocket() {
	return _socket;
}

std::string& CSession::GetSessionId() {
	return _session_id;
}

void CSession::SetUserId(int uid)
{
	_user_uid = uid;
}

int CSession::GetUserId()
{
	return _user_uid;
}

void CSession::Start(){
	ReadNext();
}

void CSession::Send(std::string_view msg, std::uint16_t msgid) {
	if (_b_close.load()) {
		return;
	}
	auto frame = lightchat::frame::Encode(msgid, msg);
	if (!frame) {
		return;
	}

	std::lock_guard<std::mutex> lock(_send_lock);
	if (_b_close.load() || !_socket.is_open() || _send_que.size() > MAX_SENDQUE) {
		return;
	}
	_send_que.push(std::make_shared<const std::string>(std::move(*frame)));
	if (_send_que.size() == 1) {
		WriteNext();
	}
}

// 调用方持有发送锁。即使 Close 清空队列，异步写入也要保留帧的所有权。
void CSession::WriteNext() {
	auto frame = _send_que.front();
	boost::asio::async_write(_socket, boost::asio::buffer(*frame),
		[self = SharedSelf(), frame](const boost::system::error_code& error, std::size_t) {
			self->HandleWrite(error);
		});
}

void CSession::Close() {
	std::lock_guard<std::mutex> lock(_session_mtx);
	if (_b_close.exchange(true)) {
		return;
	}
	std::lock_guard<std::mutex> send_lock(_send_lock);
	boost::system::error_code ec;
	if (_socket.is_open()) {
		_socket.shutdown(tcp::socket::shutdown_both, ec);
		_socket.close(ec);
	}
	decltype(_send_que) empty;
	std::swap(_send_que, empty);
}

std::shared_ptr<CSession>CSession::SharedSelf() {
	return shared_from_this();
}

void CSession::ReadNext() {
	std::lock_guard<std::mutex> lock(_session_mtx);
	if (_b_close.load()) return;
	_socket.async_read_some(boost::asio::buffer(_data),
		[self = SharedSelf(), this](const boost::system::error_code& ec, std::size_t size) {
			if (_b_close.load()) return;
			if (!_server->CheckValid(_session_id)) {
				Close();
				return;
			}

			try {
				const auto dispatch = [&](std::uint16_t id, std::string_view body) {
					UpdateHeartbeat();
					LogicSystem::GetInstance()->PostMsgToQue(
						std::make_shared<LogicNode>(self, static_cast<short>(id), body));
				};
				if (_decoder.Feed(std::string_view(_data, size), dispatch) && !ec && size > 0) {
					ReadNext();
					return;
				}
			} catch (const std::exception&) {
				std::cerr << "TCP read failed" << std::endl;
			}
			Close();
			DealExceptionSession();
		});
}

void CSession::HandleWrite(const boost::system::error_code& error) {
	try {
		if (!error) {
			std::lock_guard<std::mutex> lock(_send_lock);
			if (_send_que.empty()) {
				return;
			}
			_send_que.pop();
			if (!_send_que.empty() && !_b_close.load() && _socket.is_open()) {
				WriteNext();
			}
		}
		else {
			if (_b_close.load()) {
				return;
			}
			std::cout << "handle write failed, error is " << error.message() << endl;
			Close();
			DealExceptionSession();
		}
	}
	catch (std::exception& e) {
		std::cerr << "Operation failed" << endl;
	}
}

void CSession::NotifyOffline(int uid) {

	Json::Value  rtvalue;
	rtvalue["error"] = ErrorCodes::Success;
	rtvalue["uid"] = uid;

	std::string return_str = rtvalue.toStyledString();

	Send(return_str, ID_NOTIFY_OFF_LINE_REQ);
	return;
}

LogicNode::LogicNode(shared_ptr<CSession> session, short id, std::string_view body)
	: _session(std::move(session)), _msg_id(id), _body(body) {
}

bool CSession::IsHeartbeatExpired(std::time_t& now) {
	double diff_sec = std::difftime(now, _last_heartbeat);
	if (diff_sec > 45) {
		return true;
	}

	return false;
}

void CSession::UpdateHeartbeat()
{
	time_t now = std::time(nullptr);
	_last_heartbeat = now;
}

void CSession::DealExceptionSession(bool update_count)
{
	auto self = shared_from_this();
	const int uid = GetUserId();
	if (uid <= 0) {
		_server->ClearSession(_session_id, update_count);
		return;
	}
	auto uid_str = std::to_string(uid);
	auto lock_key = LOCK_PREFIX + uid_str;
	auto identifier = RedisMgr::GetInstance()->acquireLock(lock_key, LOCK_TIME_OUT, ACQUIRE_TIME_OUT);
	Defer defer([identifier, lock_key, self, this, update_count]() {
		_server->ClearSession(_session_id, update_count);
		if (!identifier.empty()) {
			RedisMgr::GetInstance()->releaseLock(lock_key, identifier);
		}
	});

	if (identifier.empty()) {
		return;
	}
	std::string redis_session_id = "";
	auto bsuccess = RedisMgr::GetInstance()->Get(USER_SESSION_PREFIX + uid_str, redis_session_id);
	if (!bsuccess) {
		return;
	}

	if (redis_session_id != _session_id) {
		return;
	}

	RedisMgr::GetInstance()->Del(USER_SESSION_PREFIX + uid_str);
	RedisMgr::GetInstance()->Del(USERIPPREFIX + uid_str);
}
