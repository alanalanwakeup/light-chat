#include "MysqlDao.h"
#include "ConfigMgr.h"
MysqlDao::MysqlDao() : pool_(std::make_unique<MySqlPool>(5)) {}

MysqlDao::~MysqlDao(){
	pool_->Close();
}

bool MysqlDao::CheckPwd(const std::string& email, const std::string& pwd, UserInfo& userInfo) {
	auto con = pool_->getConnection();
	if (con == nullptr) {
		return false;
	}

	Defer defer([this, &con]() {
		pool_->returnConnection(std::move(con));
		});

	try {

		// 准备SQL语句
		std::unique_ptr<sql::PreparedStatement> pstmt(con->prepareStatement("SELECT uid, name, email, lightchat_id, pwd FROM user WHERE email = ?"));
		pstmt->setString(1, email);

		// 执行查询
		std::unique_ptr<sql::ResultSet> res(pstmt->executeQuery());
		if (!res->next() || !lightchat::CheckPassword(pwd, res->getString("pwd"))) {
			return false;
		}
		userInfo.name = res->getString("name");
		userInfo.email = res->getString("email");
		userInfo.uid = res->getInt("uid");
		userInfo.lightchat_id = res->getString("lightchat_id");
		return userInfo.uid > 0;
	}
	catch (sql::SQLException& e) {
		std::cerr << "MySQL error code: " << e.getErrorCode()
			<< ", SQLState: " << e.getSQLState() << std::endl;
		return false;
	}
}

ErrorCodes MysqlDao::Register(const lightchat::Registration& input, UserInfo& user) {
    const auto hash = lightchat::HashPassword(input.password);
    if (hash.empty()) return RegistrationFailed;
    auto db = pool_->getConnection();
    if (!db) return RegistrationFailed;
    Defer release([&] { pool_->returnConnection(std::move(db)); });
    try {
        static thread_local std::mt19937 generator(std::random_device{}());
        db->setAutoCommit(false);
        std::unique_ptr<sql::PreparedStatement> insert(db->prepareStatement(
            "INSERT INTO user (name, lightchat_id, email, pwd, sex, icon, `desc`) "
            "VALUES (?, ?, ?, ?, 0, ?, '')"));
        insert->setString(1, input.name);
        insert->setString(3, input.email);
        insert->setString(4, hash);
        insert->setString(5, input.icon);
        for (int attempt = 0; attempt < 16; ++attempt) {
            const auto id = lightchat::InitialHandle(generator);
            insert->setString(2, id);
            try {
                if (insert->executeUpdate() != 1) return RegistrationFailed;
            } catch (const sql::SQLException& error) {
                if (error.getErrorCode() != 1062) throw;
                // 由唯一索引裁定并发冲突。区分重复邮箱和随机 ID 碰撞。
                db->rollback();
                std::unique_ptr<sql::PreparedStatement> find(db->prepareStatement(
                    "SELECT 1 FROM user WHERE email = ?"));
                find->setString(1, input.email);
                std::unique_ptr<sql::ResultSet> existing(find->executeQuery());
                if (existing->next()) return UserExist;
                continue;
            }
            std::unique_ptr<sql::Statement> query(db->createStatement());
            std::unique_ptr<sql::ResultSet> row(query->executeQuery("SELECT LAST_INSERT_ID()"));
            if (!row->next() || row->getInt(1) <= 0) return RegistrationFailed;
            user = {input.name, row->getInt(1), input.email, id};
            db->commit();
            return Success;
        }
    } catch (const sql::SQLException& error) {
        std::cerr << "Registration SQL error " << error.getErrorCode() << std::endl;
    }
    // 连接归还时统一回滚未提交的事务并恢复自动提交。
    return RegistrationFailed;
}

lightchat::AccountWrite MysqlDao::ResetPassword(const lightchat::PasswordReset& input) {
    auto db = pool_->getConnection();
    if (!db) return {PasswdUpFailed};
    Defer release([&] { pool_->returnConnection(std::move(db)); });
    try {
        db->setAutoCommit(false);
        // 唯一索引定位邮箱，逐字节核对两项，避免默认排序规则忽略大小写或重音。
        std::unique_ptr<sql::PreparedStatement> find(db->prepareStatement(
            "SELECT uid, email, lightchat_id FROM user WHERE email = ? FOR UPDATE"));
        find->setString(1, input.email);
        std::unique_ptr<sql::ResultSet> row(find->executeQuery());
        if (!row->next() || input.email != row->getString("email").asStdString() ||
            input.handle != row->getString("lightchat_id").asStdString()) return {EmailNotMatch};
        const auto uid = row->getInt("uid");
        if (uid <= 0) return {PasswdUpFailed};
        const auto hash = lightchat::HashPassword(input.password);
        if (hash.empty()) return {PasswdUpFailed};
        std::unique_ptr<sql::PreparedStatement> update(db->prepareStatement(
            "UPDATE user SET pwd = ? WHERE uid = ?"));
        update->setString(1, hash);
        update->setInt(2, uid);
        if (update->executeUpdate() != 1) return {PasswdUpFailed};
        db->commit();
        return {Success, uid};
    } catch (const sql::SQLException& error) {
        std::cerr << "Password reset SQL error " << error.getErrorCode() << std::endl;
        return {PasswdUpFailed};
    }
}
