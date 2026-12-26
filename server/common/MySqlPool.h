#pragma once
#include "ConnectionPool.h"
#include "ConfigMgr.h"
#include <mysql_driver.h>
#include <mysql_connection.h>
#include <cppconn/prepared_statement.h>
#include <cppconn/resultset.h>
#include <cppconn/statement.h>
#include <cppconn/exception.h>

class MySqlPool : public ConnectionPool<std::unique_ptr<sql::Connection>> {
public:
    explicit MySqlPool(std::size_t size) : ConnectionPool(size) {
        auto mysql = ConfigMgr::Inst()["Mysql"];
        const auto path = mysql.GetValue("Socket");
        url_ = path.empty() ? "tcp://" + mysql.GetValue("Host") + ":" + mysql.GetValue("Port")
                            : "unix://" + path;
        user_ = mysql.GetValue("User");
        pass_ = mysql.GetValue("Passwd");
        schema_ = mysql.GetValue("Schema");
    }

    std::unique_ptr<sql::Connection> getConnection() {
        try {
            return take([this] {
                auto* driver = sql::mysql::get_mysql_driver_instance();
                std::unique_ptr<sql::Connection> db(driver->connect(url_, user_, pass_));
                db->setSchema(schema_);
                return db;
            });
        } catch (const sql::SQLException& e) {
            std::cerr << "MySQL connection failed, code " << e.getErrorCode() << std::endl;
            return nullptr;
        }
    }

    void returnConnection(std::unique_ptr<sql::Connection> db) {
        try {
            if (db->isClosed()) {
                db.reset();
            } else if (!db->getAutoCommit()) {
                db->rollback();
                db->setAutoCommit(true);
            }
        } catch (const sql::SQLException&) {
            db.reset();
        }
        put(std::move(db));
    }

private:
    std::string url_, user_, pass_, schema_;
};
