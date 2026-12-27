#include "UserMgr.h"
#include "CSession.h"
#include "Access.h"
#include "HistoryPage.h"
#include "MysqlMgr.h"
#include "RedisMgr.h"

UserMgr:: ~ UserMgr(){
	_uid_to_session.clear();
}

std::shared_ptr<CSession> UserMgr::GetSession(int uid)
{
	std::lock_guard<std::mutex> lock(_session_mtx);
	auto iter = _uid_to_session.find(uid);
	if (iter == _uid_to_session.end()) {
		return nullptr;
	}

	return iter->second;
}

bool UserMgr::NotifyAddFriend(int from, int to) {
	if (!GetSession(to)) return false;
	// 同节点和跨节点都读取已提交的申请，不依赖 RPC 中的消息正文或备注。
	const auto info = MysqlMgr::GetInstance()->LatestApplication(from, to);
	if (!info) return false;
	const auto notice = lightchat::FriendNotice(from, to, *info);
	if (notice.isNull()) return false;
	// 查库期间可能发生换端登录，按最新绑定投递。
	const auto session = GetSession(to);
	if (!session || session->IsClosed() || session->GetUserId() != to) return false;
	session->Send(notice.toStyledString(), ID_NOTIFY_ADD_FRIEND_REQ);
	return true;
}

bool UserMgr::NotifyAuthFriend(const ApprovalRef& ref) {
	if (!GetSession(ref.applicant)) return false;
	FriendApproval notice;
	if (!MysqlMgr::GetInstance()->GetApprovalNotice(ref, notice)) return false;
	const auto session = GetSession(ref.applicant);
	if (!session || session->IsClosed() || session->GetUserId() != ref.applicant) return false;
	session->Send(lightchat::EncodeApproval(notice, ref.applicant), ID_NOTIFY_AUTH_FRIEND_REQ);
	return true;
}

std::size_t UserMgr::SessionCount() {
	std::lock_guard<std::mutex> lock(_session_mtx);
	return _uid_to_session.size();
}

void UserMgr::SetUserSession(int uid, std::shared_ptr<CSession> session)
{
	std::lock_guard<std::mutex> lock(_session_mtx);
	_uid_to_session[uid] = session;
}

void UserMgr::RmvUserSession(int uid, std::string session_id)
{
	{
		std::lock_guard<std::mutex> lock(_session_mtx);
		auto iter = _uid_to_session.find(uid);
		if (iter == _uid_to_session.end()) {
			return;
		}

		auto session_id_ = iter->second->GetSessionId();
		//不相等说明是其他地方登录了
		if (session_id_ != session_id) {
			return;
		}
		_uid_to_session.erase(uid);
	}

}

UserMgr::UserMgr()
{

}
