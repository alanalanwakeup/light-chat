#pragma once
#include <condition_variable>
#include "Singleton.h"
#include <queue>
#include <thread>
#include "CSession.h"
#include <map>
#include <functional>
#include "const.h"
#include <json/json.h>
#include <json/value.h>
#include <json/reader.h>
#include <unordered_map>
#include "data.h"

class CServer;
typedef  function<void(shared_ptr<CSession>, int uid, const Json::Value& root)> FunCallBack;
class LogicSystem:public Singleton<LogicSystem>
{
	friend class Singleton<LogicSystem>;
public:
	~LogicSystem();
	void Stop();
	void PostMsgToQue(shared_ptr < LogicNode> msg);
	void SetServer(std::shared_ptr<CServer> pserver);
private:
	LogicSystem();
	void DealMsg();
	void RegisterCallBacks();
	void LoginHandler(shared_ptr<CSession> session, int uid, const Json::Value& root);
	void ApproveFriend(std::shared_ptr<CSession> session, int uid, const Json::Value& root);
	void ApplyFriend(std::shared_ptr<CSession> session, int uid, const Json::Value& root);
	void SearchUser(std::shared_ptr<CSession> session, int uid, const Json::Value& root);
	void DealChatTextMsg(std::shared_ptr<CSession> session, int uid, const Json::Value& root);
	void HeartBeatHandler(std::shared_ptr<CSession> session, int uid, const Json::Value& root);
	void UpdateUserProfile(std::shared_ptr<CSession> session, int uid, const Json::Value& root);
	void LoadApplications(std::shared_ptr<CSession> session, int uid, const Json::Value& root);
	bool GetFriendList(int self_id, std::vector<std::shared_ptr<UserInfo>> & user_list);
	void GetUserThreadsHandler(std::shared_ptr<CSession> session, int uid, const Json::Value& root);
	bool GetUserThreads(int64_t userId,
		int64_t lastId,
		int      pageSize,
		std::vector<std::shared_ptr<ChatThreadInfo>>& threads,
		bool& loadMore,
		int& nextLastId);
	void CreatePrivateChat(std::shared_ptr<CSession> session, int uid, const Json::Value& root);
	void LoadChatMsg(std::shared_ptr<CSession> session, int uid, const Json::Value& root);
	void MarkThreadRead(std::shared_ptr<CSession> session, int uid, const Json::Value& root);
	void UpdateFriendRemark(std::shared_ptr<CSession> session, int uid, const Json::Value& root);
	void DeleteFriend(std::shared_ptr<CSession> session, int uid, const Json::Value& root);
	void GetFriendRelation(std::shared_ptr<CSession> session, int uid, const Json::Value& root);
	std::thread _worker_thread;
	std::queue<shared_ptr<LogicNode>> _msg_que;
	std::mutex _mutex;
	std::condition_variable _consume;
	bool _b_stop;
	std::map<short, FunCallBack> _fun_callbacks;
	std::shared_ptr<CServer> _p_server;
};
