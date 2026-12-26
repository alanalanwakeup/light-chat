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
	bool HSet(const std::string &key, const std::string  &hkey, const std::string &value);
	std::string HGet(const std::string &key, const std::string &hkey);
	bool HIncrBy(const std::string& key, const std::string& hkey, long long increment, long long& value);
	bool HDel(const std::string& key, const std::string& field);
	bool Del(const std::string &key);
	void Close() {
		_con_pool->Close();
	}

	std::string acquireLock(const std::string& lockName,
		int lockTimeout, int acquireTimeout);

	bool releaseLock(const std::string& lockName,
		const std::string& identifier);

	void DecreaseCount(std::string server_name);
	void InitCount(std::string server_name);
	void DelCount(std::string server_name);
private:
	RedisMgr();
	unique_ptr<RedisConPool>  _con_pool;
};
