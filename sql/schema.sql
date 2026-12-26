-- V1 基线，只在新的空数据库执行。应用表统一使用 InnoDB 和 utf8mb4。
SET NAMES utf8mb4;

CREATE TABLE `user` (
    uid INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    name VARCHAR(255) NOT NULL,
    lightchat_id VARCHAR(20) NOT NULL,
    lightchat_id_updated_at DATE NULL,
    email VARCHAR(254) NOT NULL,
    pwd VARCHAR(255) NOT NULL,
    sex TINYINT NOT NULL DEFAULT 0,
    icon TEXT NOT NULL,
    `desc` TEXT NOT NULL,
    UNIQUE KEY user_account (lightchat_id),
    UNIQUE KEY user_email (email),
    CHECK (CHAR_LENGTH(TRIM(lightchat_id)) > 0)
) ENGINE=InnoDB AUTO_INCREMENT=1111 DEFAULT CHARSET=utf8mb4;

CREATE TABLE friend (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    self_id INT NOT NULL,
    friend_id INT NOT NULL,
    remark VARCHAR(255) NOT NULL DEFAULT '',
    status TINYINT NOT NULL DEFAULT 1,
    deleted_at DATETIME NULL,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY friend_direction (self_id, friend_id),
    FOREIGN KEY (self_id) REFERENCES `user` (uid),
    FOREIGN KEY (friend_id) REFERENCES `user` (uid),
    CHECK (self_id <> friend_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE friend_apply (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    from_uid INT NOT NULL,
    to_uid INT NOT NULL,
    descs TEXT NOT NULL,
    request_remark VARCHAR(255) NOT NULL DEFAULT '',
    status TINYINT NOT NULL DEFAULT 0,
    KEY applications (to_uid, from_uid, id),
    FOREIGN KEY (from_uid) REFERENCES `user` (uid),
    FOREIGN KEY (to_uid) REFERENCES `user` (uid)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE chat_thread (
    thread_id BIGINT AUTO_INCREMENT PRIMARY KEY,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE private_chat (
    thread_id BIGINT PRIMARY KEY,
    user1_id INT NOT NULL,
    user2_id INT NOT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY private_members (user1_id, user2_id),
    KEY member_threads (user2_id, thread_id),
    FOREIGN KEY (thread_id) REFERENCES chat_thread (thread_id),
    FOREIGN KEY (user1_id) REFERENCES `user` (uid),
    FOREIGN KEY (user2_id) REFERENCES `user` (uid),
    CHECK (user1_id < user2_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE chat_message (
    message_id BIGINT AUTO_INCREMENT PRIMARY KEY,
    thread_id BIGINT NOT NULL,
    sender_id INT NOT NULL,
    recv_id INT NOT NULL,
    unique_id VARCHAR(64) COLLATE utf8mb4_bin NULL,
    content TEXT NOT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    status INT NOT NULL,
    UNIQUE KEY client_message (thread_id, sender_id, unique_id),
    KEY history (thread_id, message_id),
    FOREIGN KEY (thread_id) REFERENCES private_chat (thread_id),
    FOREIGN KEY (sender_id) REFERENCES `user` (uid),
    FOREIGN KEY (recv_id) REFERENCES `user` (uid)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE chat_thread_read_state (
    user_id INT NOT NULL,
    thread_id BIGINT NOT NULL,
    last_read_message_id BIGINT NOT NULL DEFAULT 0,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (user_id, thread_id),
    FOREIGN KEY (user_id) REFERENCES `user` (uid),
    FOREIGN KEY (thread_id) REFERENCES private_chat (thread_id),
    CHECK (last_read_message_id >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
