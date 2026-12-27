#pragma once
#include <functional>
#include "MessageIds.h"

enum ErrorCodes {
	Success = 0,
	Error_Json = 1001,  //Json解析错误
	RPCFailed = 1002,  //RPC请求错误
	VarifyExpired = 1003, //验证码过期
	VarifyCodeErr = 1004, //验证码错误
	UserExist = 1005,       //用户已经存在
	PasswdErr = 1006,    //密码错误
	EmailNotMatch = 1007,  //邮箱不匹配
	PasswdUpFailed = 1008,  //更新密码失败
	PasswdInvalid = 1009,   //密码更新失败
	TokenInvalid = 1010,   //Token失效
	UidInvalid = 1011,  //uid无效
	CREATE_CHAT_FAILED = 1012, //创建聊天失败
	LOAD_CHAT_FAILED = 1013, //加载聊天失败
	ProfileUpdateFailed = 1014,
	LightChatIdUpdateLimited = 1015,
	LightChatIdExist = 1016,
	FriendRelationInvalid = 1017,
};

// Defer类
class Defer {
public:
	// 接受一个lambda表达式或者函数指针
	Defer(std::function<void()> func) : func_(func) {}

	// 析构函数中执行传入的函数
	~Defer() {
		func_();
	}

private:
	std::function<void()> func_;
};

#define MAX_RECVQUE  10000
#define MAX_SENDQUE 1000

#define MAX_FILE_TRANSFER_SIZE (100LL * 1024 * 1024)
#define FILE_TRANSFER_CHUNK_SIZE (16 * 1024)
#define USERIPPREFIX  "uip_"
#define USERTOKENPREFIX  "utoken_"
#define IPCOUNTPREFIX  "ipcount_"
#define USER_BASE_INFO "ubaseinfo_"
#define LOGIN_COUNT  "logincount"
#define LIGHTCHAT_ID_INFO  "lightchatidinfo_"
#define NAME_INFO  LIGHTCHAT_ID_INFO
#define LOCK_PREFIX "lock_"
#define USER_SESSION_PREFIX "usession_"
#define LOCK_COUNT "lockcount"

//分布式锁的持有时间
#define LOCK_TIME_OUT 10
//分布式锁的重试时间
#define ACQUIRE_TIME_OUT 5
