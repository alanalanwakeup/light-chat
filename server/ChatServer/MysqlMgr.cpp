#include "MysqlMgr.h"

MysqlMgr::~MysqlMgr() {

}

MysqlMgr::MysqlMgr() {
}

std::shared_ptr<UserInfo> MysqlMgr::GetUser(int uid)
{
	return _dao.GetUser(uid);
}

ErrorCodes MysqlMgr::UpdateUserProfile(int uid, const ProfileUpdate& changes, ProfileResult& result) {
	return _dao.UpdateUserProfile(uid, changes, result);
}

ErrorCodes MysqlMgr::SearchUser(int self_id, const std::string& key, SearchResult& result) {
	return _dao.SearchUser(self_id, key, result);
}

ErrorCodes MysqlMgr::ApplyFriend(int from, int to, const std::string& message, const std::string& remark) {
	return _dao.ApplyFriend(from, to, message, remark);
}

ErrorCodes MysqlMgr::ApproveFriend(int recipient, int applicant, const std::string& remark, FriendApproval& result) {
	return _dao.ApproveFriend(recipient, applicant, remark, result);
}

bool MysqlMgr::GetApprovalNotice(const ApprovalRef& ref, FriendApproval& notice) {
	return _dao.GetApprovalNotice(ref, notice);
}

std::shared_ptr<ApplyInfo> MysqlMgr::LatestApplication(int from, int to) {
	if (from <= 0 || to <= 0 || from == to) return nullptr;
	std::vector<std::shared_ptr<ApplyInfo>> entries;
	if (!_dao.GetApplyList(to, entries, 0, 1, from) || entries.empty()) return nullptr;
	return entries.front();
}

bool MysqlMgr::GetApplyList(int touid,
	std::vector<std::shared_ptr<ApplyInfo>>& applyList, std::int64_t begin, int limit) {

	return _dao.GetApplyList(touid, applyList, begin, limit);
}

bool MysqlMgr::GetFriendList(int self_id, std::vector<std::shared_ptr<UserInfo> >& user_info) {
	return _dao.GetFriendList(self_id, user_info);
}

bool MysqlMgr::GetUserThreads(int64_t userId,
	int64_t lastId,
	int      pageSize,
	std::vector<std::shared_ptr<ChatThreadInfo>>& threads,
	bool& loadMore,
	int& nextLastId)
{
	return _dao.GetUserThreads(userId, lastId, pageSize, threads, loadMore, nextLastId);
}

bool MysqlMgr::CreatePrivateChat(int user1_id, int user2_id, int& thread_id)
{
	return _dao.CreatePrivateChat(user1_id, user2_id, thread_id);
}

std::shared_ptr<PageResult> MysqlMgr::LoadChatMsg(int threadId, int lastId, int pageSize)
{
	return _dao.LoadChatMsg(threadId, lastId, pageSize);
}

bool MysqlMgr::AddChatMsg(std::vector<ChatMessage>& chat_datas) {
	return _dao.AddChatMsg(chat_datas);
}
bool MysqlMgr::MarkThreadRead(int user_id, int thread_id, int last_read_message_id) {
    return _dao.MarkThreadRead(user_id, thread_id, last_read_message_id);
}

ErrorCodes MysqlMgr::DeleteFriend(int self_id, int friend_id) {
	return _dao.DeleteFriend(self_id, friend_id);
}

ErrorCodes MysqlMgr::UpdateFriendRemark(int self_id, int friend_id, const std::string& remark) {
	return _dao.UpdateFriendRemark(self_id, friend_id, remark);
}

bool MysqlMgr::IsFriendActiveBothWays(int self_id, int friend_id) {
	return _dao.IsFriendActiveBothWays(self_id, friend_id);
}

int MysqlMgr::PrivatePeer(int thread_id, int uid) {
	return _dao.PrivatePeer(thread_id, uid);
}
