#pragma once
#include "RedisConPool.h"
#include "Singleton.h"
#include "const.h"

class RedisMgr: public Singleton<RedisMgr>,
	public std::enable_shared_from_this<RedisMgr>
{
	friend class Singleton<RedisMgr>;
public:
	~RedisMgr();
	bool Get(const std::string &key, std::string& value);
	bool Set(const std::string &key, const std::string &value);
	std::string HGet(const std::string &key, const std::string &hkey);
	bool HIncrBy(const std::string& key, const std::string& hkey, long long increment, long long& value);
	void Close() {
		_con_pool->Close();
	}

	std::string acquireLock(const std::string& lockName,
		int lockTimeout, int acquireTimeout);

	bool releaseLock(const std::string& lockName,
		const std::string& identifier);

private:
	RedisMgr();
	unique_ptr<RedisConPool>  _con_pool;
};
