#include "WebSocketBridge.h"
#include "LogicSystem.h"
#include "Auth.h"
#include "Verification.h"
#include "VerifyGrpcClient.h"
#include "HttpConnection.h"
#include "MysqlMgr.h"
#include "StatusGrpcClient.h"

LogicSystem::LogicSystem() {
	RegPost("/get_varifycode", [](std::shared_ptr<HttpConnection> connection) {
		const auto body = beast::buffers_to_string(connection->_request.body().data());
		Json::Value request, result;
		if (!lightchat::ParseObject(body, request) || request.size() != 1 || !request["email"].isString()
			|| !lightchat::verification::ValidEmail(request["email"].asString())) {
			result["error"] = Error_Json;
		} else {
			const auto email = request["email"].asString();
			result["error"] = RequestEmailCode(email);
			result["email"] = email;
		}
		connection->_response.set(http::field::content_type, "application/json");
		beast::ostream(connection->_response.body()) << result.toStyledString();
		return true;
	});

    RegPost("/user_register", [](std::shared_ptr<HttpConnection> connection) {
        const auto body = beast::buffers_to_string(connection->_request.body().data());
        Json::Value request, result;
        lightchat::Registration input;
        auto error = lightchat::ParseObject(body, request)
            ? lightchat::ReadRegistration(request, input) : Error_Json;
        if (error == Success) {
            UserInfo user{};
            error = lightchat::WithEmailCode(input.email, input.code, [&] {
                return lightchat::AccountWrite{MysqlMgr::GetInstance()->Register(input, user)};
            });
            if (error == Success) {
                result["uid"] = user.uid;
                result["name"] = user.name;
                result["email"] = user.email;
                result["lightchat_id"] = user.lightchat_id;
                result["icon"] = input.icon;
            }
        }
        result["error"] = error;
        connection->_response.set(http::field::content_type, "application/json");
        beast::ostream(connection->_response.body()) << result.toStyledString();
        return true;
    });

    RegPost("/reset_pwd", [](std::shared_ptr<HttpConnection> connection) {
        const auto body = beast::buffers_to_string(connection->_request.body().data());
        Json::Value request, result;
        lightchat::PasswordReset input;
        auto error = lightchat::ParseObject(body, request)
            ? lightchat::ReadPasswordReset(request, input) : Error_Json;
        if (error == Success) {
            error = lightchat::WithEmailCode(input.email, input.code, [&] {
                return MysqlMgr::GetInstance()->ResetPassword(input);
            });
            if (error == Success) {
                result["email"] = input.email;
                result["lightchat_id"] = input.handle;
            }
        }
        result["error"] = error;
        connection->_response.set(http::field::content_type, "application/json");
        beast::ostream(connection->_response.body()) << result.toStyledString();
        return true;
    });

	RegPost("/user_login", [](std::shared_ptr<HttpConnection> connection) {
		auto body_str = boost::beast::buffers_to_string(connection->_request.body().data());
		connection->_response.set(http::field::content_type, "text/json");
		Json::Value root;
		Json::Value src_root;
		if (!lightchat::ParseObject(body_str, src_root) || !lightchat::ValidLoginFields(src_root)) {
			std::cout << "Failed to parse JSON data!" << std::endl;
			root["error"] = ErrorCodes::Error_Json;
			std::string jsonstr = root.toStyledString();
			beast::ostream(connection->_response.body()) << jsonstr;
			return true;
		}

		auto email = src_root["email"].asString();
		auto pwd = src_root["passwd"].asString();
		UserInfo userInfo;
		//查询数据库判断用户名和密码是否匹配
		bool pwd_valid = !email.empty() && !pwd.empty() && MysqlMgr::GetInstance()->CheckPwd(email, pwd, userInfo);
		if (!pwd_valid) {
			std::cout << " user pwd not match" << std::endl;
			root["error"] = ErrorCodes::PasswdInvalid;
			std::string jsonstr = root.toStyledString();
			beast::ostream(connection->_response.body()) << jsonstr;
			return true;
		}

		//查询StatusServer找到合适的连接
		auto reply = StatusGrpcClient::GetInstance()->GetChatServer(userInfo.uid);
		if (reply.error() || reply.token().empty() || reply.host().empty() || reply.port().empty()) {
			std::cout << " grpc get chat server failed, error is " << reply.error()<< std::endl;
			root["error"] = ErrorCodes::RPCFailed;
			std::string jsonstr = root.toStyledString();
			beast::ostream(connection->_response.body()) << jsonstr;
			return true;
		}

		root["error"] = 0;
		root["email"] = email;
		root["uid"] = userInfo.uid;
		root["lightchat_id"] = userInfo.lightchat_id;
		root["token"] = reply.token();
		root["host"] = reply.host();
		root["port"] = reply.port();
		const auto path = lightchat::web::ConfiguredRoutes().PathFor(reply.host(), reply.port());
		if (!path.empty()) root["ws_path"] = path;
		std::string jsonstr = root.toStyledString();
		beast::ostream(connection->_response.body()) << jsonstr;
		return true;
		});
}

void LogicSystem::RegGet(std::string url, HttpHandler handler) {
	_get_handlers.insert(make_pair(url, handler));
}

void LogicSystem::RegPost(std::string url, HttpHandler handler) {
	_post_handlers.insert(make_pair(url, handler));
}

LogicSystem::~LogicSystem() {

}

bool LogicSystem::HandleGet(std::string path, std::shared_ptr<HttpConnection> con) {
	if (_get_handlers.find(path) == _get_handlers.end()) {
		return false;
	}

	_get_handlers[path](con);
	return true;
}

bool LogicSystem::HandlePost(std::string path, std::shared_ptr<HttpConnection> con) {
	if (_post_handlers.find(path) == _post_handlers.end()) {
		return false;
	}

	_post_handlers[path](con);
	return true;
}
