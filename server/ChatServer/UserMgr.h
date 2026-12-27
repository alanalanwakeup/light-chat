#pragma once
#include "Singleton.h"
#include <unordered_map>
#include <memory>
#include <mutex>

struct ApprovalRef;
class CSession;
class UserMgr: public Singleton<UserMgr>
{
	friend class Singleton<UserMgr>;
public:
	~UserMgr();
	std::shared_ptr<CSession> GetSession(int uid);
	bool NotifyAddFriend(int from, int to);
	bool NotifyAuthFriend(const ApprovalRef& ref);
	std::size_t SessionCount();
	void SetUserSession(int uid, std::shared_ptr<CSession> session);
	void RmvUserSession(int uid, std::string session_id);
private:
	UserMgr();
	std::mutex _session_mtx;
	std::unordered_map<int, std::shared_ptr<CSession>> _uid_to_session;
};
