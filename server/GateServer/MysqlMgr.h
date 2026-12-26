#pragma once
#include "const.h"
#include "MysqlDao.h"
class MysqlMgr: public Singleton<MysqlMgr>
{
	friend class Singleton<MysqlMgr>;
public:
	~MysqlMgr();

	bool CheckPwd(const std::string& email, const std::string& pwd, UserInfo& userInfo);
private:
	MysqlMgr();
	MysqlDao  _dao;
};
