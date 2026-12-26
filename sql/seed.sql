-- 仅供空白隔离库使用。由调用方在同一连接中设置两个随机口令。
SET NAMES utf8mb4;
START TRANSACTION;
INSERT INTO `user` (uid, name, lightchat_id, email, pwd, icon, `desc`) VALUES
    (7, '七号', 'demoseven', 'seven@example.invalid', @pwd7, '', ''),
    (8, '八号', 'demoeight', 'eight@example.invalid', @pwd8, '', '');
INSERT INTO friend (self_id, friend_id, remark) VALUES (7, 8, '甲'), (8, 7, '乙');
INSERT INTO chat_thread (thread_id, created_at) VALUES (9, '2000-01-01 00:00:00');
INSERT INTO private_chat (thread_id, user1_id, user2_id, created_at)
    VALUES (9, 7, 8, '2000-01-01 00:00:00');
INSERT INTO chat_thread_read_state (user_id, thread_id, last_read_message_id)
    VALUES (7, 9, 0), (8, 9, 0);
COMMIT;
