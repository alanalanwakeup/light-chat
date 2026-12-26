-- 模拟旧版结构。升级后按 uid 保留两位用户，旧账号转成小写 ID，昵称作为显示名。
CREATE TABLE `user` (
    id INT AUTO_INCREMENT PRIMARY KEY, uid INT NOT NULL, name VARCHAR(32),
    nick VARCHAR(64), email VARCHAR(254), pwd VARCHAR(255) NOT NULL,
    sex TINYINT, icon VARCHAR(255), `desc` VARCHAR(255)
);
INSERT INTO `user` VALUES
    (1, 7, 'DemoSeven', '七号', 'seven@example.invalid', @pwd7, 0, '', ''),
    (2, 8, 'DemoEight', '八号', 'eight@example.invalid', @pwd8, 0, '', '');

-- 重复的同向关系保留最早的备注，缺失的反向关系使用对方显示名。
CREATE TABLE friend (id INT PRIMARY KEY, self_id INT, friend_id INT, `back` VARCHAR(255));
INSERT INTO friend VALUES (1, 7, 8, '甲'), (2, 7, 8, '较晚的备注');
CREATE TABLE friend_apply (
    id INT PRIMARY KEY, from_uid INT, to_uid INT, descs VARCHAR(255),
    back_name VARCHAR(255), status TINYINT
);
INSERT INTO friend_apply VALUES (1, 7, 8, '', '申请备注', 1);

-- 仅复制私聊 9，成员按 uid 排序。历史 41 保留，群聊 10 和消息 42 只留在原库。
CREATE TABLE chat_thread (thread_id BIGINT PRIMARY KEY, type VARCHAR(16), created_at DATETIME);
CREATE TABLE private_chat (thread_id BIGINT PRIMARY KEY, user1_id INT, user2_id INT, created_at DATETIME);
CREATE TABLE chat_message (
    message_id BIGINT PRIMARY KEY, thread_id BIGINT, sender_id INT, recv_id INT,
    content TEXT, created_at DATETIME, updated_at DATETIME, status INT
);
SET @t = '2000-01-01 00:00:00';
INSERT INTO chat_thread VALUES (9, 'private', @t), (10, 'group', @t);
INSERT INTO private_chat VALUES (9, 8, 7, @t);
INSERT INTO chat_message VALUES
    (41, 9, 7, 8, '合成历史', @t, @t, 2),
    (42, 10, 7, 8, '仅保留在旧库', @t, @t, 2);
