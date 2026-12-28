#include "MysqlDao.h"
#include "Access.h"
#include "utils.h"
#include <limits>
#include "ConfigMgr.h"
#include <algorithm>

MysqlDao::MysqlDao() : pool_(std::make_unique<MySqlPool>(5)) {}

MysqlDao::~MysqlDao() {
	pool_->Close();
}

namespace {
bool ReadUser(sql::Connection& con, int uid, UserInfo& user) {
	std::unique_ptr<sql::PreparedStatement> pstmt(con.prepareStatement(
		"SELECT email, name, lightchat_id, `desc`, sex, icon, "
		"DATE_FORMAT(lightchat_id_updated_at, '%Y-%m-%d') AS lightchat_id_updated_at_date, "
		"DATE_FORMAT(DATE_ADD(lightchat_id_updated_at, INTERVAL 365 DAY), '%Y-%m-%d') AS lightchat_id_next_update_date "
		"FROM user WHERE uid = ?"));
	pstmt->setInt(1, uid);
	std::unique_ptr<sql::ResultSet> row(pstmt->executeQuery());
	if (!row->next()) return false;
	user.uid = uid;
	user.email = row->getString("email");
	user.name = row->getString("name");
	user.lightchat_id = row->getString("lightchat_id");
	if (!row->isNull("lightchat_id_updated_at_date")) {
		user.lightchat_id_updated_at = row->getString("lightchat_id_updated_at_date");
	}
	if (!row->isNull("lightchat_id_next_update_date")) {
		user.lightchat_id_next_update_date = row->getString("lightchat_id_next_update_date");
	}
	user.desc = row->getString("desc");
	user.sex = row->getInt("sex");
	user.icon = row->getString("icon");
	return true;
}

// 在本人行锁内取旧 ID，用同一份记录判断是否需要更新日期及删除缓存。
ErrorCodes CheckIdChange(sql::Connection& con, int uid, const std::string& id, ProfileResult& result) {
	std::unique_ptr<sql::PreparedStatement> lock(con.prepareStatement(
		"SELECT lightchat_id, DATEDIFF(CURDATE(), lightchat_id_updated_at) < 365 AS limited "
		"FROM user WHERE uid = ? FOR UPDATE"));
	lock->setInt(1, uid);
	std::unique_ptr<sql::ResultSet> row(lock->executeQuery());
	if (!row->next()) return UidInvalid;
	const auto current = row->getString("lightchat_id").asStdString();
	if (current == id) return Success;
	const bool limited = !row->isNull("limited") && row->getBoolean("limited");

	std::unique_ptr<sql::PreparedStatement> owner(con.prepareStatement(
		"SELECT uid FROM user WHERE lightchat_id = ?"));
	owner->setString(1, id);
	std::unique_ptr<sql::ResultSet> match(owner->executeQuery());
	if (match->next() && match->getInt("uid") != uid) return LightChatIdExist;
	if (limited) {
		return ReadUser(con, uid, result.user) ? LightChatIdUpdateLimited : UidInvalid;
	}
	result.previous_lightchat_id = current;
	return Success;
}
}

std::shared_ptr<UserInfo> MysqlDao::GetUser(int uid) {
	auto con = pool_->getConnection();
	if (!con) return nullptr;
	Defer release([this, &con]() { pool_->returnConnection(std::move(con)); });
	try {
		auto user = std::make_shared<UserInfo>();
		return ReadUser(*con, uid, *user) ? user : nullptr;
	} catch (const sql::SQLException& e) {
		std::cerr << "MySQL error code: " << e.getErrorCode() << std::endl;
		return nullptr;
	}
}

ErrorCodes MysqlDao::UpdateUserProfile(int uid, const ProfileUpdate& changes, ProfileResult& result) {
	auto con = pool_->getConnection();
	if (!con) return ProfileUpdateFailed;
	Defer release([this, &con]() { pool_->returnConnection(std::move(con)); });
	try {
		con->setAutoCommit(false);
		if (changes.lightchat_id) {
			const auto status = CheckIdChange(*con, uid, *changes.lightchat_id, result);
			if (status != Success) return status;
		}
		const bool change_id = !result.previous_lightchat_id.empty();
		if (changes.icon) {
			std::unique_ptr<sql::PreparedStatement> update(con->prepareStatement(
				"UPDATE user SET icon=? WHERE uid=?"));
			update->setString(1, *changes.icon);
			update->setInt(2, uid);
			update->executeUpdate();
		} else if (changes.name || changes.sex || change_id) {
			std::unique_ptr<sql::PreparedStatement> update(con->prepareStatement(
				"UPDATE user SET name = IF(?, ?, name), sex = IF(?, ?, sex), "
				"lightchat_id = IF(?, ?, lightchat_id), "
				"lightchat_id_updated_at = IF(?, CURDATE(), lightchat_id_updated_at) WHERE uid = ?"));
			update->setBoolean(1, changes.name.has_value());
			update->setString(2, changes.name.value_or(""));
			update->setBoolean(3, changes.sex.has_value());
			update->setInt(4, changes.sex.value_or(0));
			update->setBoolean(5, change_id);
			update->setString(6, changes.lightchat_id.value_or(""));
			update->setBoolean(7, change_id);
			update->setInt(8, uid);
			update->executeUpdate();
		}
		if (!ReadUser(*con, uid, result.user)) return UidInvalid;
		con->commit();
		return Success;
	} catch (const sql::SQLException& e) {
		// 两个账号可同时通过占用检查，最终以唯一键为准。
		if (e.getErrorCode() == 1062 && changes.lightchat_id) return LightChatIdExist;
		std::cerr << "MySQL error code: " << e.getErrorCode() << std::endl;
		return ProfileUpdateFailed;
	}
}

ErrorCodes MysqlDao::SearchUser(int self_id, const std::string& key, SearchResult& result) {
	auto con = pool_->getConnection();
	if (!con) return LOAD_CHAT_FAILED;
	Defer release([this, &con]() { pool_->returnConnection(std::move(con)); });
	try {
		// 数字也可能是完整 ID。优先取唯一键命中的用户，在同一份快照中核对双向关系。
		std::unique_ptr<sql::PreparedStatement> query(con->prepareStatement(
			"SELECT u.uid, u.name, u.lightchat_id, u.sex, "
			"EXISTS (SELECT 1 FROM friend mine JOIN friend peer "
			"ON peer.self_id = mine.friend_id AND peer.friend_id = mine.self_id "
			"WHERE mine.self_id = ? AND mine.friend_id = u.uid "
			"AND mine.status = 1 AND peer.status = 1) AS relation_active "
			"FROM user u WHERE u.uid = COALESCE("
			"(SELECT uid FROM user WHERE lightchat_id = ?), NULLIF(?, 0))"));
		query->setInt(1, self_id);
		query->setString(2, key);
		query->setInt(3, lightchat::SearchFallbackUid(key));
		std::unique_ptr<sql::ResultSet> row(query->executeQuery());
		if (!row->next()) return UidInvalid;
		result.uid = row->getInt("uid");
		result.name = row->getString("name");
		result.lightchat_id = row->getString("lightchat_id");
		result.sex = row->getInt("sex");
		result.relation_active = result.uid != self_id && row->getBoolean("relation_active");
		return Success;
	} catch (const sql::SQLException& e) {
		std::cerr << "MySQL error code: " << e.getErrorCode() << std::endl;
		return LOAD_CHAT_FAILED;
	}
}

namespace {
// 线程和消息在旧协议中是正整数。不能把超出范围的自增编号截断后返回。
int LastInsertId(sql::Connection& db) {
	std::unique_ptr<sql::Statement> statement(db.createStatement());
	std::unique_ptr<sql::ResultSet> row(statement->executeQuery("SELECT LAST_INSERT_ID()"));
	if (!row->next()) return 0;
	const auto id = row->getUInt64(1);
	return id <= std::numeric_limits<int>::max() ? static_cast<int>(id) : 0;
}

// 1027 和通过申请共用建聊逻辑。调用方先核对或写入关系，并负责事务边界。
int EnsurePrivateChat(sql::Connection& db, int first, int second) {
	const int low = std::min(first, second);
	const int high = std::max(first, second);
	std::unique_ptr<sql::PreparedStatement> find(db.prepareStatement(
		"SELECT thread_id FROM private_chat WHERE (user1_id=? AND user2_id=?) "
		"OR (user1_id=? AND user2_id=?) FOR UPDATE"));
	find->setInt(1, low);
	find->setInt(2, high);
	find->setInt(3, high);
	find->setInt(4, low);
	std::unique_ptr<sql::ResultSet> row(find->executeQuery());
	if (row->next()) {
		const auto id = row->getInt64("thread_id");
		return id > 0 && id <= std::numeric_limits<int>::max() ? static_cast<int>(id) : 0;
	}

	std::unique_ptr<sql::Statement> create(db.createStatement());
	if (create->executeUpdate("INSERT INTO chat_thread (created_at) VALUES (NOW())") != 1) return 0;
	const int id = LastInsertId(db);
	if (!id) return 0;
	std::unique_ptr<sql::PreparedStatement> insert(db.prepareStatement(
		"INSERT INTO private_chat (thread_id,user1_id,user2_id) VALUES (?,?,?)"));
	insert->setInt(1, id);
	insert->setInt(2, low);
	insert->setInt(3, high);
	return insert->executeUpdate() == 1 ? id : 0;
}

bool InsertMessages(sql::Connection& db, std::vector<ChatMessage>& messages) {
	// 初始消息没有客户端重试标识，使用 NULL 以免和上次通过时的确认消息冲突。
	std::unique_ptr<sql::PreparedStatement> insert(db.prepareStatement(
		"INSERT INTO chat_message "
		"(thread_id, sender_id, recv_id, unique_id, content, created_at, updated_at, status) "
		"VALUES (?, ?, ?, NULLIF(?, ''), ?, ?, ?, ?) "
		"ON DUPLICATE KEY UPDATE message_id = LAST_INSERT_ID(message_id), updated_at = updated_at"));
	std::unique_ptr<sql::PreparedStatement> stored;
	for (auto& msg : messages) {
		insert->setInt(1, msg.thread_id);
		insert->setInt(2, msg.sender_id);
		insert->setInt(3, msg.recv_id);
		insert->setString(4, msg.unique_id);
		insert->setString(5, msg.content);
		insert->setString(6, msg.chat_time);
		insert->setString(7, msg.chat_time);
		insert->setInt(8, msg.status);
		insert->executeUpdate();
		msg.message_id = LastInsertId(db);
		if (!msg.message_id) return false;
		// 重复键可能对应另一份正文。只允许原样重试，确认与推送均采用首次入库时间。
		if (!msg.unique_id.empty()) {
			if (!stored) stored.reset(db.prepareStatement(
				"SELECT unique_id,content,created_at FROM chat_message WHERE message_id=?"));
			stored->setInt(1, msg.message_id);
			std::unique_ptr<sql::ResultSet> row(stored->executeQuery());
			if (!row->next() || row->getString("unique_id").asStdString() != msg.unique_id ||
				row->getString("content").asStdString() != msg.content) return false;
			msg.chat_time = row->getString("created_at").asStdString();
		}
	}
	return true;
}

struct PendingApplication {
	std::int64_t id = 0;
	std::string remark;
	std::string description;
};

// 提交和审批共用锁顺序。from 始终是申请人，to 始终是接收人。
ErrorCodes LockApplication(sql::Connection& db, int from, int to, PendingApplication& pending) {
	// 旧数据允许多条同方向记录。即使还没有申请，也能按固定顺序锁住双方。
	std::unique_ptr<sql::PreparedStatement> users(db.prepareStatement(
		"SELECT uid FROM user WHERE uid IN (?, ?) ORDER BY uid FOR UPDATE"));
	users->setInt(1, std::min(from, to));
	users->setInt(2, std::max(from, to));
	std::unique_ptr<sql::ResultSet> pair(users->executeQuery());
	if (!pair->next() || !pair->next()) return UidInvalid;

	std::unique_ptr<sql::PreparedStatement> friends(db.prepareStatement(
		"SELECT 1 FROM friend a JOIN friend b "
		"ON a.self_id=b.friend_id AND a.friend_id=b.self_id "
		"WHERE a.self_id=? AND a.friend_id=? AND a.status=1 AND b.status=1 FOR UPDATE"));
	friends->setInt(1, from);
	friends->setInt(2, to);
	std::unique_ptr<sql::ResultSet> active(friends->executeQuery());
	if (active->next()) return FriendRelationInvalid;

	std::unique_ptr<sql::PreparedStatement> latest(db.prepareStatement(
		"SELECT id, status, request_remark, descs FROM friend_apply WHERE to_uid=? AND from_uid=? "
		"ORDER BY id DESC LIMIT 1 FOR UPDATE"));
	latest->setInt(1, to);
	latest->setInt(2, from);
	std::unique_ptr<sql::ResultSet> row(latest->executeQuery());
	// 先取最新记录再判断状态，避免把旧的未处理记录当作新申请。
	if (row->next() && row->getInt("status") == 0) {
		pending.id = row->getInt64("id");
		pending.remark = row->getString("request_remark");
		pending.description = row->getString("descs");
	}
	return Success;
}
}

ErrorCodes MysqlDao::ApplyFriend(int from, int to, const std::string& message, const std::string& remark) {
	auto con = pool_->getConnection();
	if (!con) return ProfileUpdateFailed;
	// 归还连接时 MySqlPool 会回滚未提交的事务并恢复自动提交。
	Defer release([this, &con]() { pool_->returnConnection(std::move(con)); });
	try {
		con->setAutoCommit(false);
		PendingApplication pending;
		const auto error = LockApplication(*con, from, to, pending);
		if (error != Success) return error;
		std::unique_ptr<sql::PreparedStatement> write(con->prepareStatement(pending.id
			? "UPDATE friend_apply SET descs=?, request_remark=? WHERE id=?"
			: "INSERT INTO friend_apply (descs, request_remark, from_uid, to_uid) VALUES (?,?,?,?)"));
		write->setString(1, message);
		write->setString(2, remark);
		if (pending.id) {
			write->setInt64(3, pending.id);
		} else {
			write->setInt(3, from);
			write->setInt(4, to);
		}
		// 待处理记录已锁定。同值重试时零行变化也视为成功。
		write->executeUpdate();
		con->commit();
		return Success;
	} catch (const sql::SQLException& e) {
		std::cerr << "MySQL error code: " << e.getErrorCode() << std::endl;
		return ProfileUpdateFailed;
	}
}

ErrorCodes MysqlDao::ApproveFriend(int recipient, int applicant, const std::string& remark, FriendApproval& result) {
	auto con = pool_->getConnection();
	if (!con) return ProfileUpdateFailed;
	Defer release([this, &con]() { pool_->returnConnection(std::move(con)); });
	try {
		con->setAutoCommit(false);
		PendingApplication pending;
		const auto error = LockApplication(*con, applicant, recipient, pending);
		if (error != Success) return error;
		const auto reverse = lightchat::FriendText(pending.remark);
		if (!pending.id || reverse.empty()) return FriendRelationInvalid;

		std::unique_ptr<sql::PreparedStatement> profile(con->prepareStatement(
			"SELECT name, lightchat_id, sex, icon FROM user WHERE uid=?"));
		profile->setInt(1, applicant);
		std::unique_ptr<sql::ResultSet> row(profile->executeQuery());
		if (!row->next()) return UidInvalid;
		auto& peer = result.peer;
		peer.remark = remark;
		peer.uid = applicant;
		peer.name = row->getString("name");
		peer.lightchat_id = row->getString("lightchat_id");
		peer.sex = row->getInt("sex");
		peer.icon = row->getString("icon");

		std::unique_ptr<sql::PreparedStatement> approve(con->prepareStatement(
			"UPDATE friend_apply SET status=1 WHERE id=? AND status=0"));
		approve->setInt64(1, pending.id);
		if (approve->executeUpdate() != 1) return FriendRelationInvalid;

		std::unique_ptr<sql::PreparedStatement> save(con->prepareStatement(
			"INSERT INTO friend (self_id, friend_id, remark, status, deleted_at) VALUES (?,?,?,1,NULL) "
			"ON DUPLICATE KEY UPDATE remark=?, status=1, deleted_at=NULL, updated_at=NOW()"));
		const auto saveFriend = [&](int owner, int other, const std::string& value) {
			save->setInt(1, owner);
			save->setInt(2, other);
			save->setString(3, value);
			save->setString(4, value);
			save->executeUpdate();
		};
		saveFriend(recipient, applicant, remark);
		saveFriend(applicant, recipient, reverse);

		result.thread_id = EnsurePrivateChat(*con, recipient, applicant);
		if (!result.thread_id) return ProfileUpdateFailed;
		// 恢复的私聊可能不在本次登录列表里。只取本方游标，审批本身不标记已读。
		std::unique_ptr<sql::PreparedStatement> read(con->prepareStatement(
			"SELECT last_read_message_id FROM chat_thread_read_state WHERE user_id=? AND thread_id=?"));
		read->setInt(1, recipient);
		read->setInt(2, result.thread_id);
		std::unique_ptr<sql::ResultSet> cursor(read->executeQuery());
		result.last_read_message_id = cursor->next() ? cursor->getInt("last_read_message_id") : 0;
		result.SetMessages(recipient, pending.description, getCurrentTimestamp());
		if (!InsertMessages(*con, result.messages)) return ProfileUpdateFailed;
		con->commit();
		return Success;
	} catch (const sql::SQLException& e) {
		std::cerr << "MySQL error code: " << e.getErrorCode() << std::endl;
		return ProfileUpdateFailed;
	}
}

bool MysqlDao::GetApprovalNotice(const ApprovalRef& ref, FriendApproval& notice) {
	if (ref.approver <= 0 || ref.applicant <= 0 || ref.approver == ref.applicant ||
		ref.thread_id <= 0 || ref.introduction_id < 0 || ref.confirmation_id <= ref.introduction_id) return false;
	auto con = pool_->getConnection();
	if (!con) return false;
	Defer release([this, &con]() { pool_->returnConnection(std::move(con)); });
	try {
		// 一次查询核对最新申请、双向关系、会话成员和消息。只读取申请人一侧的备注和已读位置。
		std::unique_ptr<sql::PreparedStatement> query(con->prepareStatement(R"(
			SELECT u.name, u.lightchat_id, u.sex, u.icon, mine.remark, a.descs,
			       COALESCE(rs.last_read_message_id, 0) AS last_read,
			       m.message_id, m.sender_id, m.recv_id, m.content, m.created_at
			FROM (SELECT from_uid, to_uid, descs, status FROM friend_apply
			      WHERE from_uid=? AND to_uid=? ORDER BY id DESC LIMIT 1) a
			JOIN user u ON u.uid=a.to_uid
			JOIN friend mine ON mine.self_id=a.from_uid AND mine.friend_id=a.to_uid AND mine.status=1
			JOIN friend peer ON peer.self_id=a.to_uid AND peer.friend_id=a.from_uid AND peer.status=1
			JOIN private_chat p ON p.thread_id=? AND (
			    (p.user1_id=a.from_uid AND p.user2_id=a.to_uid) OR (p.user2_id=a.from_uid AND p.user1_id=a.to_uid))
			LEFT JOIN chat_thread_read_state rs ON rs.user_id=a.from_uid AND rs.thread_id=p.thread_id
			JOIN chat_message m ON m.thread_id=p.thread_id AND m.message_id IN (?,?)
			WHERE a.status=1 AND m.status=2 AND m.unique_id IS NULL ORDER BY m.message_id
		)"));
		query->setInt(1, ref.applicant);
		query->setInt(2, ref.approver);
		query->setInt(3, ref.thread_id);
		query->setInt(4, ref.introduction_id);
		query->setInt(5, ref.confirmation_id);
		std::unique_ptr<sql::ResultSet> row(query->executeQuery());
		if (!row->next()) return false;
		auto& peer = notice.peer;
		peer.uid = ref.approver;
		peer.name = row->getString("name");
		peer.lightchat_id = row->getString("lightchat_id");
		peer.sex = row->getInt("sex");
		peer.icon = row->getString("icon");
		peer.remark = row->getString("remark");
		if (peer.remark.empty()) return false;
		notice.last_read_message_id = row->getInt("last_read");
		notice.thread_id = ref.thread_id;
		const std::string description = row->getString("descs");
		if (description.empty() != (ref.introduction_id == 0)) return false;
		// 通知的消息方向与 1014 相同。资料视角相反，不能拿通知的 peer 当作申请人。
		notice.messages.clear();
		do {
			const bool intro = ref.introduction_id && notice.messages.empty();
			const int id = intro ? ref.introduction_id : ref.confirmation_id;
			const int sender = intro ? ref.applicant : ref.approver;
			const int receiver = intro ? ref.approver : ref.applicant;
			const std::string text = row->getString("content");
			if (row->getInt("message_id") != id || row->getInt("sender_id") != sender ||
				row->getInt("recv_id") != receiver || text != (intro ? description : "We are friends now!")) return false;
			notice.messages.push_back({id, ref.thread_id, sender, receiver, "", text, row->getString("created_at"), 2});
		} while (row->next());
		return notice.messages.back().message_id == ref.confirmation_id;
	} catch (const sql::SQLException& e) {
		std::cerr << "MySQL error code: " << e.getErrorCode() << std::endl;
		return false;
	}
}

bool MysqlDao::GetApplyList(int touid, std::vector<std::shared_ptr<ApplyInfo>>& applyList, std::int64_t begin, int limit, int from) {
	auto con = pool_->getConnection();
	if (con == nullptr) {
		return false;
	}

	Defer defer([this, &con]() {
		pool_->returnConnection(std::move(con));
		});

	try {
		// 准备SQL语句, 根据起始id和限制条数返回列表

		// 单向保留的联系人仍可收到重新申请，只有双向好友才视为已通过。
		std::unique_ptr<sql::PreparedStatement> pstmt(con->prepareStatement(
			"select apply.id, apply.from_uid, apply.descs, user.name, "
			"case when peer.self_id is null then apply.status else 1 end as status, "
			"user.lightchat_id, user.sex, user.icon from friend_apply as apply "
			"join (select from_uid, max(id) as max_id from friend_apply where to_uid = ? and id > ? "
			"and (? = 0 or from_uid = ?) group by from_uid) latest "
			"on apply.from_uid = latest.from_uid and apply.id = latest.max_id "
			"join user on apply.from_uid = user.uid "
			"left join friend mine on mine.self_id=apply.to_uid and mine.friend_id=apply.from_uid and mine.status=1 "
			"left join friend peer on peer.self_id=mine.friend_id and peer.friend_id=mine.self_id and peer.status=1 "
			"where apply.to_uid = ? order by apply.id ASC LIMIT ? "));

		pstmt->setInt(1, touid); // 将uid替换为你要查询的uid
		pstmt->setInt64(2, begin); // 起始id
		// 登录取所有申请人，在线通知只取指定申请人，不受登录页大小限制。
		pstmt->setInt(3, from);
		pstmt->setInt(4, from);
		pstmt->setInt(5, touid);
		pstmt->setInt(6, limit);
		// 执行查询
		std::unique_ptr<sql::ResultSet> res(pstmt->executeQuery());
		// 遍历结果集
		while (res->next()) {
			auto name = res->getString("name");
			auto uid = res->getInt("from_uid");
			auto status = res->getInt("status");
			auto lightchat_id = res->getString("lightchat_id");
			auto sex = res->getInt("sex");
			auto apply_ptr = std::make_shared<ApplyInfo>(uid, name, res->getString("descs"), res->getString("icon"), lightchat_id, sex, status, res->getInt64("id"));
			applyList.push_back(apply_ptr);
		}
		return true;
	}
	catch (sql::SQLException& e) {
		std::cerr << "MySQL error code: " << e.getErrorCode()
			<< ", SQLState: " << e.getSQLState() << std::endl;
		return false;
	}
}

bool MysqlDao::GetFriendList(int self_id, std::vector<std::shared_ptr<UserInfo> >& user_info_list) {

	auto con = pool_->getConnection();
	if (con == nullptr) {
		return false;
	}

	Defer defer([this, &con]() {
		pool_->returnConnection(std::move(con));
		});

	try {
		// 准备SQL语句, 根据起始id和限制条数返回列表

		std::unique_ptr<sql::PreparedStatement> pstmt(con->prepareStatement("select * from friend where self_id = ? and status = 1 "));

		pstmt->setInt(1, self_id); // 将uid替换为你要查询的uid

		// 执行查询
		std::unique_ptr<sql::ResultSet> res(pstmt->executeQuery());
		// 遍历结果集
		while (res->next()) {
			auto friend_id = res->getInt("friend_id");
			auto remark = res->getString("remark");
			//再一次查询friend_id对应的信息
			auto user_info = GetUser(friend_id);
			if (user_info == nullptr) {
				continue;
			}

			user_info->remark = remark;
			user_info_list.push_back(user_info);
		}
		return true;
	}
	catch (sql::SQLException& e) {
		std::cerr << "MySQL error code: " << e.getErrorCode()
			<< ", SQLState: " << e.getSQLState() << std::endl;
		return false;
	}

	return true;
}

// 新增两个输出参数：loadMore, nextLastId
bool MysqlDao::GetUserThreads(
	int64_t userId,
	int64_t lastId,
	int      pageSize,
	std::vector<std::shared_ptr<ChatThreadInfo>>& threads,
	bool& loadMore,
	int& nextLastId)
{
	// 初始状态
	loadMore = false;
	nextLastId = lastId;
	threads.clear();

	auto con = pool_->getConnection();
	if (!con) {
		return false;
	}
	Defer defer([this, &con]() {
		pool_->returnConnection(std::move(con));
		});


	try {
		// 先限定可见的私聊页，再按同一快照中的最大消息号取一行。空会话也保留。
		const std::string sql = R"(
            WITH thread_page AS (
                SELECT pc.thread_id, pc.user1_id, pc.user2_id,
                       (SELECT MAX(m.message_id) FROM chat_message m
                         WHERE m.thread_id = pc.thread_id) AS latest_id
                  FROM private_chat pc
                  JOIN friend fr
                    ON fr.self_id = ?
                   AND fr.friend_id = CASE WHEN pc.user1_id = ? THEN pc.user2_id ELSE pc.user1_id END
                   AND fr.status = 1
                 WHERE (pc.user1_id = ? OR pc.user2_id = ?) AND pc.thread_id > ?
                 ORDER BY pc.thread_id
                 LIMIT ?
            )
            SELECT t.thread_id, 'private' AS type, t.user1_id, t.user2_id,
                   COALESCE(t.latest_id, 0) AS latest_message_id,
                   COALESCE(last_msg.unique_id, '') AS latest_key,
                   last_msg.content AS latest_content, last_msg.created_at AS latest_time,
                   (SELECT COUNT(*) FROM chat_message cm
                     LEFT JOIN chat_thread_read_state rs
                       ON rs.user_id = ? AND rs.thread_id = cm.thread_id
                    WHERE cm.thread_id = t.thread_id
                      AND cm.message_id > COALESCE(rs.last_read_message_id, 0)
                      AND cm.sender_id <> ?) AS unread_count
              FROM thread_page t
              LEFT JOIN chat_message last_msg
                ON last_msg.message_id = t.latest_id
               AND ((last_msg.sender_id = t.user1_id AND last_msg.recv_id = t.user2_id)
                 OR (last_msg.sender_id = t.user2_id AND last_msg.recv_id = t.user1_id))
             ORDER BY t.thread_id
		)";

		std::unique_ptr<sql::PreparedStatement> pstmt(con->prepareStatement(sql));
		int idx = 1;
		pstmt->setInt64(idx++, userId);              // friend.self_id
		pstmt->setInt64(idx++, userId);              // private other id case
		pstmt->setInt64(idx++, userId);              // private.user1_id
		pstmt->setInt64(idx++, userId);              // private.user2_id
		pstmt->setInt64(idx++, lastId);              // private.thread_id > lastId
		pstmt->setInt(idx++, pageSize + 1);          // LIMIT pageSize+1
		pstmt->setInt64(idx++, userId);              // read_state.user_id
		pstmt->setInt64(idx++, userId);              // unread sender_id != userId

		// 执行
		std::unique_ptr<sql::ResultSet> res(pstmt->executeQuery());

		// 先把所有行读到临时容器
		std::vector<std::shared_ptr<ChatThreadInfo>> tmp;
		while (res->next()) {
			auto cti = std::make_shared<ChatThreadInfo>();
			cti->_thread_id = res->getInt64("thread_id");
			cti->_type = res->getString("type");
			cti->_user1_id = res->getInt64("user1_id");
			cti->_user2_id = res->getInt64("user2_id");
			cti->_latest_message_id = res->getInt64("latest_message_id");
			cti->_unread_count = res->getInt64("unread_count");
			if (cti->_latest_message_id > 0 && !res->isNull("latest_time")) {
				cti->_latest_key = res->getString("latest_key");
				cti->_latest_content = res->getString("latest_content");
				cti->_latest_time = res->getString("latest_time");
			}
			tmp.push_back(cti);
		}

		// 判断是否多取到一条
		if ((int)tmp.size() > pageSize) {
			loadMore = true;
			tmp.pop_back();  // 丢掉第 pageSize+1 条
		}

		// 如果还有数据，更新 nextLastId 为最后一条的 thread_id
		if (!tmp.empty()) {
			nextLastId = tmp.back()->_thread_id;
		}

		// 移入输出向量
		threads = std::move(tmp);
	}
	catch (sql::SQLException& e) {
		std::cerr << "MySQL error code: " << e.getErrorCode()
			<< ", SQLState: " << e.getSQLState() << std::endl;
		return false;
	}

	return true;
}

bool MysqlDao::CreatePrivateChat(int user1_id, int user2_id, int& thread_id) {
	if (!IsFriendActiveBothWays(user1_id, user2_id)) return false;
	auto con = pool_->getConnection();
	if (!con) return false;
	Defer release([this, &con]() { pool_->returnConnection(std::move(con)); });
	try {
		con->setAutoCommit(false);
		thread_id = EnsurePrivateChat(*con, user1_id, user2_id);
		if (thread_id <= 0) return false;
		con->commit();
		return true;
	} catch (const sql::SQLException& e) {
		std::cerr << "MySQL error code: " << e.getErrorCode() << std::endl;
		return false;
	}
}

std::shared_ptr<PageResult> MysqlDao::LoadChatMsg(int thread_id, int last_message_id, int page_size)
{
	auto con = pool_->getConnection();
	if (!con) {
		return nullptr;
	}
	Defer defer([this, &con]() {
		pool_->returnConnection(std::move(con));
		});

	try {
		auto page_res = std::make_shared<PageResult>();
		page_res->load_more = false;
		page_res->next_cursor = last_message_id;

		// SQL：多取一条，用于判断是否还有更多
		const std::string sql = R"(
        SELECT message_id, thread_id, sender_id, recv_id, COALESCE(unique_id, '') AS client_id, content,
               created_at, updated_at, status
        FROM chat_message
        WHERE thread_id = ?
          AND message_id > ?
        ORDER BY message_id ASC
        LIMIT ?
		)";

		uint32_t fetch_limit = page_size + 1;
		auto pstmt = std::unique_ptr<sql::PreparedStatement>(
			con->prepareStatement(sql)
			);
		pstmt->setInt(1, thread_id);
		pstmt->setInt(2, last_message_id);
		pstmt->setInt(3, fetch_limit);

		auto rs = std::unique_ptr<sql::ResultSet>(pstmt->executeQuery());

		// 读取 fetch_limit 条记录
		while (rs->next()) {
			ChatMessage msg;
			msg.message_id = rs->getUInt64("message_id");
			msg.thread_id = rs->getUInt64("thread_id");
			msg.sender_id = rs->getUInt64("sender_id");
			msg.recv_id = rs->getUInt64("recv_id");
			msg.unique_id = rs->getString("client_id");
			msg.content = rs->getString("content");
			msg.chat_time = rs->getString("created_at");
			msg.status = rs->getInt("status");
			page_res->messages.push_back(std::move(msg));
		}

        if (page_res->messages.size() > static_cast<size_t>(page_size)) {
            page_res->load_more = true;
            page_res->messages.pop_back();
        }
        if (!page_res->messages.empty()) {
            page_res->next_cursor = page_res->messages.back().message_id;
        }

		return page_res;
	}
	catch (sql::SQLException& e) {
		std::cerr << "SQLException: " << e.getErrorCode() << std::endl;
		return nullptr;
	}
	return nullptr;

}

bool MysqlDao::MarkThreadRead(int user_id, int thread_id, int last_read_message_id) {
    auto con = pool_->getConnection();
    if (!con) {
        return false;
    }
    Defer defer([this, &con]() {
        pool_->returnConnection(std::move(con));
        });

	try {
		std::unique_ptr<sql::PreparedStatement> pstmt(
            con->prepareStatement(
                "INSERT INTO chat_thread_read_state "
                "(user_id, thread_id, last_read_message_id, updated_at) "
                "VALUES (?, ?, ?, NOW()) "
                "ON DUPLICATE KEY UPDATE "
                "updated_at = CASE "
                "  WHEN VALUES(last_read_message_id) > last_read_message_id THEN NOW() "
                "  ELSE updated_at "
                "END, "
                "last_read_message_id = CASE "
                "  WHEN VALUES(last_read_message_id) > last_read_message_id THEN VALUES(last_read_message_id) "
                "  ELSE last_read_message_id "
                "END"
            )
        );

        pstmt->setInt(1, user_id);
        pstmt->setInt(2, thread_id);
        pstmt->setInt(3, last_read_message_id);
        pstmt->executeUpdate();
        return true;
    }
    catch (sql::SQLException& e) {
        std::cerr << "SQLException: " << e.getErrorCode() << std::endl;
        return false;
    }
}
bool MysqlDao::AddChatMsg(std::vector<ChatMessage>& chat_datas) {
	auto con = pool_->getConnection();
	if (!con) return false;
	Defer release([this, &con]() { pool_->returnConnection(std::move(con)); });
	try {
		con->setAutoCommit(false);
		if (!InsertMessages(*con, chat_datas)) return false;
		con->commit();
		return true;
	} catch (const sql::SQLException& e) {
		std::cerr << "MySQL error code: " << e.getErrorCode() << std::endl;
		return false;
	}
}

ErrorCodes MysqlDao::DeleteFriend(int self_id, int friend_id) {
	auto con = pool_->getConnection();
	if (!con) return ProfileUpdateFailed;
	Defer release([this, &con]() { pool_->returnConnection(std::move(con)); });
	try {
		std::unique_ptr<sql::PreparedStatement> update(con->prepareStatement(
			"UPDATE friend SET status = 0, deleted_at = NOW(), updated_at = NOW() "
			"WHERE self_id = ? AND friend_id = ? AND status = 1"));
		update->setInt(1, self_id);
		update->setInt(2, friend_id);
		return update->executeUpdate() == 1 ? Success : FriendRelationInvalid;
	} catch (const sql::SQLException& e) {
		std::cerr << "MySQL error code: " << e.getErrorCode() << std::endl;
		return ProfileUpdateFailed;
	}
}

ErrorCodes MysqlDao::UpdateFriendRemark(int self_id, int friend_id, const std::string& remark) {
	auto con = pool_->getConnection();
	if (!con) return ProfileUpdateFailed;
	Defer release([this, &con]() { pool_->returnConnection(std::move(con)); });
	try {
		// 在同一条语句里核对双向关系，只写当前用户的记录。
		const std::string friends =
			"friend AS mine JOIN friend AS peer "
			"ON peer.self_id = mine.friend_id AND peer.friend_id = mine.self_id ";
		const std::string active =
			"WHERE mine.self_id = ? AND mine.friend_id = ? AND mine.status = 1 AND peer.status = 1";
		std::unique_ptr<sql::PreparedStatement> update(con->prepareStatement(
			"UPDATE " + friends + "SET mine.remark = ? " + active));
		update->setString(1, remark);
		update->setInt(2, self_id);
		update->setInt(3, friend_id);
		if (update->executeUpdate() == 1) return Success;

		// 重试同一个值时 MySQL 可能报告零行变化，不能据此判定好友已失效。
		std::unique_ptr<sql::PreparedStatement> query(con->prepareStatement(
			"SELECT mine.remark FROM " + friends + active));
		query->setInt(1, self_id);
		query->setInt(2, friend_id);
		std::unique_ptr<sql::ResultSet> row(query->executeQuery());
		if (!row->next()) return FriendRelationInvalid;
		return row->getString("remark").asStdString() == remark ? Success : ProfileUpdateFailed;
	} catch (const sql::SQLException& e) {
		std::cerr << "MySQL error code: " << e.getErrorCode() << std::endl;
		return ProfileUpdateFailed;
	}
}

bool MysqlDao::IsFriendActiveBothWays(int self_id, int friend_id) {
	auto con = pool_->getConnection();
	if (!con) {
		return false;
	}
	Defer defer([this, &con]() {
		pool_->returnConnection(std::move(con));
		});

	try {
		std::unique_ptr<sql::PreparedStatement> pstmt(con->prepareStatement(
			"SELECT COUNT(*) AS relation_count FROM friend "
			"WHERE ((self_id = ? AND friend_id = ?) OR (self_id = ? AND friend_id = ?)) "
			"AND status = 1"));
		pstmt->setInt(1, self_id);
		pstmt->setInt(2, friend_id);
		pstmt->setInt(3, friend_id);
		pstmt->setInt(4, self_id);
		std::unique_ptr<sql::ResultSet> res(pstmt->executeQuery());
		return res->next() && res->getInt("relation_count") == 2;
	}
	catch (sql::SQLException& e) {
		std::cerr << "MySQL error code: " << e.getErrorCode()
			<< ", SQLState: " << e.getSQLState() << std::endl;
		return false;
	}
}

int MysqlDao::PrivatePeer(int thread_id, int uid) {
	auto con = pool_->getConnection();
	if (!con) return 0;
	Defer release([this, &con]() { pool_->returnConnection(std::move(con)); });
	try {
		std::unique_ptr<sql::PreparedStatement> query(con->prepareStatement(
			// 历史和已读沿用会话列表的可见范围，对方单方删除不影响本方查看。
			"SELECT f.friend_id AS peer FROM private_chat pc JOIN friend f "
			"ON f.self_id = ? AND f.status = 1 "
			"AND f.friend_id = IF(pc.user1_id = f.self_id, pc.user2_id, pc.user1_id) "
			"WHERE pc.thread_id = ? AND f.self_id IN (pc.user1_id, pc.user2_id)"));
		query->setInt(1, uid);
		query->setInt(2, thread_id);
		std::unique_ptr<sql::ResultSet> row(query->executeQuery());
		return row->next() ? row->getInt("peer") : 0;
	} catch (const sql::SQLException& e) {
		std::cerr << "MySQL error code: " << e.getErrorCode() << std::endl;
		return 0;
	}
}
