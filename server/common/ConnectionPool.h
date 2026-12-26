#pragma once
#include <chrono>
#include <condition_variable>
#include <cstddef>
#include <memory>
#include <mutex>
#include <queue>

// 只保留固定数量的槽位。归还时丢弃坏连接，下次借用该槽位时再重连。
template<class Handle>
class ConnectionPool {
public:
    explicit ConnectionPool(std::size_t size) {
        while (size--) idle_.emplace();
    }

    template<class Open>
    Handle take(Open open, std::chrono::milliseconds timeout = std::chrono::seconds(2)) {
        std::unique_lock<std::mutex> lock(mutex_);
        if (!ready_.wait_for(lock, timeout, [this] { return closed_ || !idle_.empty(); })
            || closed_) return {};
        Handle item = std::move(idle_.front());
        idle_.pop();
        lock.unlock();
        if (item) return item;
        try {
            item = open();
        } catch (...) {
            put({});
            throw;
        }
        if (!item) put({});
        return item;
    }

    void put(Handle item) {
        std::lock_guard<std::mutex> lock(mutex_);
        if (closed_) return;
        idle_.push(std::move(item));
        ready_.notify_one();
    }

    void Close() {
        std::lock_guard<std::mutex> lock(mutex_);
        closed_ = true;
        decltype(idle_) empty;
        idle_.swap(empty);
        ready_.notify_all();
    }

private:
    std::mutex mutex_;
    std::condition_variable ready_;
    std::queue<Handle> idle_;
    bool closed_ = false;
};
