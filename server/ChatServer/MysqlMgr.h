#pragma once
#include "const.h"
#include "MysqlDao.h"
#include "Singleton.h"
#include <vector>

class MysqlMgr: public Singleton<MysqlMgr>
{
	friend class Singleton<MysqlMgr>;
public:
	~MysqlMgr();
	std::shared_ptr<UserInfo> GetUser(int uid);
	ErrorCodes UpdateUserProfile(int uid, const ProfileUpdate& changes, ProfileResult& result);
	ErrorCodes ApplyFriend(int from, int to, const std::string& message, const std::string& remark);
	ErrorCodes ApproveFriend(int recipient, int applicant, const std::string& remark, FriendApproval& result);
	bool GetApprovalNotice(const ApprovalRef& ref, FriendApproval& notice);
	ErrorCodes SearchUser(int self_id, const std::string& key, SearchResult& result);
	std::shared_ptr<ApplyInfo> LatestApplication(int from, int to);
	bool GetApplyList(int touid, std::vector<std::shared_ptr<ApplyInfo>>& applyList, std::int64_t begin, int limit=10);
	bool GetFriendList(int self_id, std::vector<std::shared_ptr<UserInfo> >& user_info);
	bool GetUserThreads(int64_t userId,
		int64_t lastId,
		int      pageSize,
		std::vector<std::shared_ptr<ChatThreadInfo>>& threads,
		bool& loadMore,
		int& nextLastId);

	bool CreatePrivateChat(int user1_id, int user2_id, int &thread_id);
	std::shared_ptr<PageResult> LoadChatMsg(int threadId, int lastId, int pageSize);
	bool AddChatMsg(std::vector<ChatMessage>& chat_datas);
	bool MarkThreadRead(int user_id, int thread_id, int last_read_message_id);
	int PrivatePeer(int thread_id, int uid);
	ErrorCodes UpdateFriendRemark(int self_id, int friend_id, const std::string& remark);
	ErrorCodes DeleteFriend(int self_id, int friend_id);
	bool IsFriendActiveBothWays(int self_id, int friend_id);
private:
	MysqlMgr();
	MysqlDao  _dao;
};
