#pragma once
#include "const.h"
#include "MysqlDao.h"
class MysqlMgr: public Singleton<MysqlMgr>
{
	friend class Singleton<MysqlMgr>;
public:
	~MysqlMgr();

	lightchat::AccountWrite ResetPassword(const lightchat::PasswordReset& input);
	ErrorCodes Register(const lightchat::Registration& input, UserInfo& user);
	bool CheckPwd(const std::string& email, const std::string& pwd, UserInfo& userInfo);
private:
	MysqlMgr();
	MysqlDao  _dao;
};
