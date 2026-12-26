-- 源库固定为 lightchat_legacy。执行前选择已执行 schema.sql 的新空库作为目标。
-- 保留原库及其群聊数据，不在原表执行 ALTER、UPDATE 或 DELETE。
SET NAMES utf8mb4;
DELIMITER //
CREATE PROCEDURE import_private_chat_v1()
SQL SECURITY INVOKER
BEGIN
    DECLARE EXIT HANDLER FOR SQLEXCEPTION
    BEGIN
        ROLLBACK;
        RESIGNAL;
    END;

    START TRANSACTION WITH CONSISTENT SNAPSHOT;
    IF EXISTS (SELECT 1 FROM `user`) OR EXISTS (SELECT 1 FROM chat_thread) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Destination must be empty';
    END IF;
    IF EXISTS (SELECT 1 FROM lightchat_legacy.`user` WHERE uid IS NULL OR uid <= 0) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Invalid legacy UID';
    END IF;

    IF EXISTS (SELECT 1 FROM information_schema.columns
               WHERE table_schema = 'lightchat_legacy' AND table_name = 'user'
               AND column_name = 'lightchat_id') THEN
        INSERT INTO `user` (uid, name, lightchat_id, email, pwd, sex, icon, `desc`)
        SELECT uid, name, COALESCE(NULLIF(lightchat_id, ''), LOWER(name)),
               email, pwd, COALESCE(sex, 0), COALESCE(icon, ''), COALESCE(`desc`, '')
        FROM lightchat_legacy.`user`;
        IF EXISTS (SELECT 1 FROM information_schema.columns
                   WHERE table_schema = 'lightchat_legacy' AND table_name = 'user'
                   AND column_name = 'lightchat_id_updated_at') THEN
            UPDATE `user` u JOIN lightchat_legacy.`user` old ON old.uid = u.uid
            SET u.lightchat_id_updated_at = old.lightchat_id_updated_at;
        END IF;
    ELSEIF EXISTS (SELECT 1 FROM information_schema.columns
                   WHERE table_schema = 'lightchat_legacy' AND table_name = 'user'
                   AND column_name = 'nick') THEN
        INSERT INTO `user` (uid, name, lightchat_id, email, pwd, sex, icon, `desc`)
        SELECT uid, COALESCE(NULLIF(nick, ''), name), LOWER(name), email, pwd,
               COALESCE(sex, 0), COALESCE(icon, ''), COALESCE(`desc`, '')
        FROM lightchat_legacy.`user`;
    ELSE
        INSERT INTO `user` (uid, name, lightchat_id, email, pwd, sex, icon, `desc`)
        SELECT uid, name, LOWER(name), email, pwd, COALESCE(sex, 0),
               COALESCE(icon, ''), COALESCE(`desc`, '')
        FROM lightchat_legacy.`user`;
    END IF;

    -- 先按有方向的好友关系去重，再补齐旧版缺失的反向关系。
    INSERT INTO friend (id, self_id, friend_id, remark)
    SELECT f.id, f.self_id, f.friend_id, u.name
    FROM lightchat_legacy.friend f
    JOIN (SELECT MIN(id) AS keep_id FROM lightchat_legacy.friend
          GROUP BY self_id, friend_id) k ON k.keep_id = f.id
    LEFT JOIN `user` u ON u.uid = f.friend_id;
    IF EXISTS (SELECT 1 FROM information_schema.columns
               WHERE table_schema = 'lightchat_legacy' AND table_name = 'friend'
               AND column_name = 'back') THEN
        UPDATE friend f JOIN lightchat_legacy.friend old ON f.id = old.id
        SET f.remark = old.`back` WHERE TRIM(old.`back`) <> '';
    END IF;
    IF EXISTS (SELECT 1 FROM information_schema.columns
               WHERE table_schema = 'lightchat_legacy' AND table_name = 'friend'
               AND column_name = 'remark') THEN
        UPDATE friend f JOIN lightchat_legacy.friend old ON f.id = old.id
        SET f.remark = old.remark WHERE TRIM(old.remark) <> '';
    END IF;
    IF EXISTS (SELECT 1 FROM information_schema.columns
               WHERE table_schema = 'lightchat_legacy' AND table_name = 'friend'
               AND column_name = 'status') THEN
        UPDATE friend f JOIN lightchat_legacy.friend old ON f.id = old.id
        SET f.status = COALESCE(old.status, 1);
    END IF;
    IF EXISTS (SELECT 1 FROM information_schema.columns
               WHERE table_schema = 'lightchat_legacy' AND table_name = 'friend'
               AND column_name = 'deleted_at') THEN
        UPDATE friend f JOIN lightchat_legacy.friend old ON f.id = old.id
        SET f.deleted_at = old.deleted_at;
    END IF;
    -- 在其余 UPDATE 完成后还原原值，避免触发 ON UPDATE CURRENT_TIMESTAMP。
    IF EXISTS (SELECT 1 FROM information_schema.columns
               WHERE table_schema = 'lightchat_legacy' AND table_name = 'friend'
               AND column_name = 'updated_at') THEN
        UPDATE friend f JOIN lightchat_legacy.friend old ON f.id = old.id
        SET f.updated_at = old.updated_at WHERE old.updated_at IS NOT NULL;
    END IF;
    INSERT INTO friend (self_id, friend_id, remark)
    SELECT f.friend_id, f.self_id, u.name FROM friend f
    JOIN `user` u ON u.uid = f.self_id
    LEFT JOIN friend rev ON rev.self_id = f.friend_id AND rev.friend_id = f.self_id
    WHERE f.status = 1 AND rev.id IS NULL;

    INSERT INTO friend_apply (id, from_uid, to_uid, descs, status)
    SELECT id, from_uid, to_uid, COALESCE(descs, ''), status FROM lightchat_legacy.friend_apply;
    IF EXISTS (SELECT 1 FROM information_schema.columns
               WHERE table_schema = 'lightchat_legacy' AND table_name = 'friend_apply'
               AND column_name = 'back_name') THEN
        UPDATE friend_apply a JOIN lightchat_legacy.friend_apply old ON a.id = old.id
        SET a.request_remark = COALESCE(old.back_name, '');
    END IF;
    IF EXISTS (SELECT 1 FROM information_schema.columns
               WHERE table_schema = 'lightchat_legacy' AND table_name = 'friend_apply'
               AND column_name = 'request_remark') THEN
        UPDATE friend_apply a JOIN lightchat_legacy.friend_apply old ON a.id = old.id
        SET a.request_remark = old.request_remark WHERE TRIM(old.request_remark) <> '';
    END IF;

    INSERT INTO chat_thread (thread_id, created_at)
    SELECT t.thread_id, t.created_at FROM lightchat_legacy.chat_thread t
    JOIN lightchat_legacy.private_chat p ON p.thread_id = t.thread_id;
    INSERT INTO private_chat (thread_id, user1_id, user2_id, created_at)
    SELECT thread_id, LEAST(user1_id, user2_id), GREATEST(user1_id, user2_id), created_at
    FROM lightchat_legacy.private_chat;

    INSERT INTO chat_message
        (message_id, thread_id, sender_id, recv_id, content, created_at, updated_at, status)
    SELECT m.message_id, m.thread_id, m.sender_id, m.recv_id, m.content,
           m.created_at, m.updated_at, m.status
    FROM lightchat_legacy.chat_message m JOIN private_chat p ON p.thread_id = m.thread_id;
    IF EXISTS (SELECT 1 FROM information_schema.columns
               WHERE table_schema = 'lightchat_legacy' AND table_name = 'chat_message'
               AND column_name = 'unique_id') THEN
        UPDATE chat_message m JOIN lightchat_legacy.chat_message old ON m.message_id = old.message_id
        SET m.unique_id = old.unique_id, m.updated_at = old.updated_at
        WHERE TRIM(old.unique_id) <> '';
    END IF;
    IF EXISTS (SELECT 1 FROM information_schema.tables
               WHERE table_schema = 'lightchat_legacy' AND table_name = 'chat_thread_read_state') THEN
        INSERT INTO chat_thread_read_state (user_id, thread_id, last_read_message_id, updated_at)
        SELECT r.user_id, r.thread_id, r.last_read_message_id, r.updated_at
        FROM lightchat_legacy.chat_thread_read_state r JOIN private_chat p ON p.thread_id = r.thread_id;
    END IF;
    COMMIT;
END//
DELIMITER ;
CALL import_private_chat_v1();
DROP PROCEDURE import_private_chat_v1;
