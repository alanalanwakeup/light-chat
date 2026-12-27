#include "MysqlMgr.h"

MysqlMgr::~MysqlMgr() {

}

MysqlMgr::MysqlMgr() {
}

bool MysqlMgr::CheckPwd(const std::string& email, const std::string& pwd, UserInfo& userInfo) {
	return _dao.CheckPwd(email, pwd, userInfo);
}

ErrorCodes MysqlMgr::Register(const lightchat::Registration& input, UserInfo& user) {
    return _dao.Register(input, user);
}

lightchat::AccountWrite MysqlMgr::ResetPassword(const lightchat::PasswordReset& input) {
    return _dao.ResetPassword(input);
}
