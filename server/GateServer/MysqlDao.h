#pragma once
#include "MySqlPool.h"
#include "const.h"
#include "Registration.h"

struct UserInfo {
	std::string name;
	int uid;
	std::string email;
	std::string lightchat_id;
};

class MysqlDao
{
public:
	MysqlDao();
	~MysqlDao();
	lightchat::AccountWrite ResetPassword(const lightchat::PasswordReset& input);
	ErrorCodes Register(const lightchat::Registration& input, UserInfo& user);
	bool CheckPwd(const std::string& name, const std::string& pwd, UserInfo& userInfo);
private:
	std::unique_ptr<MySqlPool> pool_;
};
