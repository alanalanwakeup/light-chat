"""在隔离实例中核对存储约定。输出只包含检查名称，不输出查询值。"""


def verify_storage(db, scripts, fresh, full):
    count = 0

    def verify(label, actual, expected):
        nonlocal count
        if actual != expected:
            raise RuntimeError(f"检查失败: {label}")
        count += 1
        print(f"PASS {label}", flush=True)

    def create(name):
        db.sql(f"CREATE DATABASE {name} CHARACTER SET utf8mb4;")
        db.sql(scripts["sql/schema.sql"], name)

    def app(query):
        return db.sql(query, "lightchat", "lightchat_app")

    passwords = f"SET @pwd7='{db.keys['user7']}', @pwd8='{db.keys['user8']}';\n"
    verify("MySQL 禁用 TCP", db.sql("SELECT @@skip_networking;"), ["1"])
    verify("Redis 拒绝未认证访问", "".join(db.redis("PING", False)).startswith("NOAUTH"), True)
    verify("Redis 私有实例读写", db.redis(
        "PING\nDBSIZE\nSET sample ok NX EX 30\nGET sample\nDEL sample\n"
        "HSET logincount node_a 0\nHINCRBY logincount node_a 1\nDEL logincount\nDBSIZE"),
        ["PONG", "0", "OK", "ok", "1", "1", "1", "1", "0"])
    if fresh:
        create("lightchat")
        db.sql(passwords + scripts["sql/seed.sql"], "lightchat")
        db.sql(f"CREATE USER 'lightchat_app'@'localhost' IDENTIFIED BY '{db.keys['app']}';"
               "GRANT SELECT, INSERT, UPDATE ON lightchat.* TO 'lightchat_app'@'localhost';")

    verify("七张业务表", app("SHOW TABLES"), [
        "chat_message", "chat_thread", "chat_thread_read_state", "friend",
        "friend_apply", "private_chat", "user"])
    verify("两个合成账号与独立口令", app(passwords + """
        SELECT uid, lightchat_id, pwd = IF(uid=7,@pwd7,@pwd8), @pwd7 <> @pwd8
        FROM user WHERE email IN ('seven@example.invalid','eight@example.invalid') ORDER BY uid
    """), ["7\tdemoseven\t1\t1", "8\tdemoeight\t1\t1"])
    verify("双向好友备注", app("""
        SELECT self_id, friend_id, remark FROM friend
        WHERE status=1 AND self_id IN (7,8) ORDER BY self_id
    """), ["7\t8\t甲", "8\t7\t乙"])
    verify("两位成员可见同一私聊", app("""
        SELECT f.self_id, t.thread_id FROM chat_thread t JOIN private_chat p USING (thread_id)
        JOIN friend f ON f.status=1 AND f.self_id IN (p.user1_id,p.user2_id)
        AND f.friend_id=IF(f.self_id=p.user1_id,p.user2_id,p.user1_id)
        WHERE t.thread_id=9 ORDER BY f.self_id
    """), ["7\t9", "8\t9"])
    if not fresh:
        print(f"复用检查通过 {count} 项，未重建或重播种")
        return
    verify("初始会话无消息且游标为零", app("""
        SELECT user_id, last_read_message_id, (SELECT COUNT(*) FROM chat_message)
        FROM chat_thread_read_state WHERE thread_id=9 ORDER BY user_id
    """), ["7\t0\t0", "8\t0\t0"])
    if not full:
        print(f"初始化检查通过 {count} 项")
        return

    def denied(label, statement, code, database="lightchat", user="root"):
        verify(label, db.sql(statement, database, user, expect_error=code), code)

    denied("应用账号不能修改表结构", "CREATE TABLE forbidden (id INT)", 1142,
           user="lightchat_app")
    denied("重复播种不覆盖账号", passwords + scripts["sql/seed.sql"], 1062)
    denied("阻止重复好友", "INSERT INTO friend(self_id,friend_id) VALUES (7,8)", 1062)
    denied("阻止反向重复私聊", "INSERT INTO private_chat VALUES (9,8,7,NOW())", 3819)
    denied("阻止游标引用缺失会话",
           "INSERT INTO chat_thread_read_state (user_id,thread_id) VALUES (7,99)", 1452)
    verify("客户端消息 ID 按线程和发送者去重", app("""
        INSERT INTO chat_message (thread_id,sender_id,recv_id,unique_id,content,status)
        VALUES (9,7,8,'m1','合成',2);
        SET @first=LAST_INSERT_ID();
        INSERT INTO chat_message (thread_id,sender_id,recv_id,unique_id,content,status)
        VALUES (9,7,8,'m1','合成',2)
        ON DUPLICATE KEY UPDATE message_id=LAST_INSERT_ID(message_id),updated_at=updated_at;
        SELECT @first=LAST_INSERT_ID(),COUNT(*) FROM chat_message;
        INSERT INTO chat_message (thread_id,sender_id,recv_id,unique_id,content,status)
        VALUES (9,8,7,'m1','合成',2),(9,7,8,NULL,'合成',2),(9,7,8,NULL,'合成',2);
        SELECT COUNT(*) FROM chat_message;
    """), ["1\t1", "4"])

    db.sql("CREATE DATABASE lightchat_legacy CHARACTER SET utf8mb4")
    db.sql(passwords + scripts["tests/fixtures/legacy.sql"], "lightchat_legacy")
    create("lightchat_v1")
    upgrade = scripts["sql/upgrade.sql"]
    db.sql(upgrade, "lightchat_v1")
    verify("升级旧账号、昵称和 UID", db.sql("""
        SELECT uid,name,lightchat_id FROM user ORDER BY uid
    """, "lightchat_v1"), ["7\t七号\tdemoseven", "8\t八号\tdemoeight"])
    verify("好友去重、补齐反向关系和申请备注", db.sql("""
        SELECT self_id,friend_id,remark FROM friend ORDER BY self_id;
        SELECT request_remark FROM friend_apply;
    """, "lightchat_v1"), ["7\t8\t甲", "8\t7\t七号", "申请备注"])
    verify("保留私聊历史，旧库群聊不变", db.sql("""
        SELECT thread_id,user1_id,user2_id FROM private_chat;
        SELECT message_id,unique_id IS NULL,content='合成历史' FROM chat_message;
        SELECT COUNT(*) FROM lightchat_legacy.chat_message;
        SELECT COUNT(*) FROM lightchat_legacy.friend WHERE self_id=7;
    """, "lightchat_v1"), ["9\t7\t8", "41\t1\t1", "2", "2"])
    denied("拒绝重复导入非空目标", upgrade, 1644, "lightchat_v1")

    db.sql("ALTER TABLE user DROP COLUMN nick", "lightchat_legacy")
    create("lightchat_name_only")
    db.sql(upgrade, "lightchat_name_only")
    verify("无昵称时保留账号名", db.sql("""
        SELECT name,lightchat_id FROM user WHERE uid=7
    """, "lightchat_name_only"), ["DemoSeven\tdemoseven"])

    db.sql("""
        ALTER TABLE user ADD COLUMN lightchat_id VARCHAR(20), ADD COLUMN lightchat_id_updated_at DATE;
        UPDATE user SET lightchat_id=CONCAT('uid',uid), lightchat_id_updated_at='2000-01-01';
        ALTER TABLE friend RENAME COLUMN `back` TO remark, ADD COLUMN status TINYINT DEFAULT 1,
            ADD COLUMN deleted_at DATETIME, ADD COLUMN updated_at DATETIME DEFAULT '2002-01-01';
        UPDATE friend SET status=0, deleted_at='2001-01-01' WHERE id=1;
        ALTER TABLE friend_apply RENAME COLUMN back_name TO request_remark;
        ALTER TABLE chat_message ADD COLUMN unique_id VARCHAR(64);
        UPDATE chat_message SET unique_id='m1';
        CREATE TABLE chat_thread_read_state AS
            SELECT 8 user_id, 9 thread_id, 41 last_read_message_id, NOW() updated_at;
    """, "lightchat_legacy")
    create("lightchat_recent")
    db.sql(upgrade, "lightchat_recent")
    verify("已升级字段、失效关系、消息键和游标", db.sql("""
        SELECT lightchat_id,lightchat_id_updated_at FROM user WHERE uid=7;
        SELECT self_id,status,DATE(deleted_at),DATE(updated_at) FROM friend;
        SELECT request_remark FROM friend_apply;
        SELECT unique_id FROM chat_message;
        SELECT user_id,last_read_message_id FROM chat_thread_read_state;
    """, "lightchat_recent"), ["uid7\t2000-01-01", "7\t0\t2001-01-01\t2002-01-01", "申请备注", "m1", "8\t41"])
    db.sql("UPDATE private_chat SET user1_id=99", "lightchat_legacy")
    create("lightchat_invalid")
    denied("孤立成员触发升级回滚", upgrade, 1452, "lightchat_invalid")
    verify("回滚后目标无部分数据", db.sql("""
        SELECT (SELECT COUNT(*) FROM user),(SELECT COUNT(*) FROM friend),
               (SELECT COUNT(*) FROM chat_thread)
    """, "lightchat_invalid"), ["0\t0\t0"])
    print(f"隔离存储检查通过 {count} 项")
