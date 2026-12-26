#pragma once
#include "MySqlPool.h"
#include "const.h"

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
	bool CheckPwd(const std::string& name, const std::string& pwd, UserInfo& userInfo);
private:
	std::unique_ptr<MySqlPool> pool_;
};
