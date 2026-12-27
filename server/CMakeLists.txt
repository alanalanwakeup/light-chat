find_package(Threads REQUIRED)
find_program(PROTOC protoc REQUIRED)
find_program(GRPC_PLUGIN grpc_cpp_plugin REQUIRED)
find_path(GRPC_INCLUDE grpcpp/grpcpp.h REQUIRED)
find_path(MYSQL_INCLUDE mysql_driver.h PATH_SUFFIXES jdbc REQUIRED)
find_path(CURL_INCLUDE curl/curl.h REQUIRED)
find_library(CURL_LIBRARY NAMES libcurl.so REQUIRED)
find_path(REDIS_INCLUDE hiredis.h PATH_SUFFIXES hiredis REQUIRED)
find_path(JSON_INCLUDE json/json.h PATH_SUFFIXES jsoncpp REQUIRED)
find_path(BOOST_INCLUDE boost/asio.hpp REQUIRED)
foreach(name crypt grpc++ grpc gpr protobuf absl_synchronization boost_filesystem mysqlcppconn hiredis jsoncpp)
    find_library(${name}_LIBRARY NAMES ${name} REQUIRED)
endforeach()

set(proto_dir "${PROJECT_SOURCE_DIR}/proto")
set(generated message.pb.cc message.pb.h message.grpc.pb.cc message.grpc.pb.h)
add_custom_command(OUTPUT ${generated}
    COMMAND "${PROTOC}" -I "${proto_dir}" --cpp_out=. --grpc_out=.
        "--plugin=protoc-gen-grpc=${GRPC_PLUGIN}" "${proto_dir}/message.proto"
    DEPENDS "${proto_dir}/message.proto" VERBATIM)
add_library(lightchat_rpc STATIC ${generated})
target_compile_features(lightchat_rpc PUBLIC cxx_std_17)
target_include_directories(lightchat_rpc PUBLIC "${CMAKE_CURRENT_BINARY_DIR}")
target_include_directories(lightchat_rpc SYSTEM PUBLIC "${GRPC_INCLUDE}")
target_link_libraries(lightchat_rpc PUBLIC "${grpc++_LIBRARY}" "${grpc_LIBRARY}"
    "${gpr_LIBRARY}" "${protobuf_LIBRARY}" "${absl_synchronization_LIBRARY}" Threads::Threads)

add_library(lightchat_config STATIC common/ConfigMgr.cpp)
target_compile_features(lightchat_config PUBLIC cxx_std_17)
target_include_directories(lightchat_config PUBLIC common)
target_include_directories(lightchat_config SYSTEM PUBLIC "${BOOST_INCLUDE}")
target_link_libraries(lightchat_config PUBLIC "${boost_filesystem_LIBRARY}")
add_library(lightchat_redis STATIC common/DistLock.cpp)
target_include_directories(lightchat_redis SYSTEM PUBLIC "${REDIS_INCLUDE}")
target_link_libraries(lightchat_redis PUBLIC lightchat_config "${hiredis_LIBRARY}")

add_executable(GateServer GateServer/GateServer.cpp GateServer/AsioIOServicePool.cpp
    GateServer/CServer.cpp GateServer/HttpConnection.cpp GateServer/LogicSystem.cpp
    GateServer/WebSocketBridge.cpp GateServer/VerifyGrpcClient.cpp
    GateServer/MysqlDao.cpp GateServer/MysqlMgr.cpp GateServer/StatusGrpcClient.cpp)
add_executable(VerifyServer VerifyServer/VerifyServer.cpp VerifyServer/Mail.cpp)
target_include_directories(VerifyServer SYSTEM PRIVATE "${CURL_INCLUDE}")
target_link_libraries(VerifyServer PRIVATE lightchat_redis "${CURL_LIBRARY}")
add_executable(StatusServer StatusServer/StatusServer.cpp StatusServer/RedisMgr.cpp
    StatusServer/StatusServiceImpl.cpp)
add_executable(ChatServer ChatServer/ChatServer.cpp ChatServer/AsioIOServicePool.cpp
    ChatServer/ChatGrpcClient.cpp ChatServer/ChatServiceImpl.cpp ChatServer/CServer.cpp
    ChatServer/CSession.cpp ChatServer/LogicSystem.cpp ChatServer/MysqlDao.cpp
    ChatServer/MysqlMgr.cpp ChatServer/RedisMgr.cpp ChatServer/UserMgr.cpp ChatServer/utils.cpp)
foreach(service GateServer StatusServer ChatServer VerifyServer)
    target_include_directories(${service} PRIVATE ${service})
    target_link_libraries(${service} PRIVATE lightchat_config lightchat_rpc)
endforeach()
foreach(service GateServer ChatServer)
    target_include_directories(${service} SYSTEM PRIVATE "${MYSQL_INCLUDE}" "${JSON_INCLUDE}")
    target_link_libraries(${service} PRIVATE "${mysqlcppconn_LIBRARY}" "${jsoncpp_LIBRARY}")
endforeach()
target_link_libraries(StatusServer PRIVATE lightchat_redis)
add_library(lightchat_access STATIC ChatServer/Access.cpp)
target_compile_features(lightchat_access PUBLIC cxx_std_17)
target_include_directories(lightchat_access PUBLIC ChatServer common)
target_include_directories(lightchat_access SYSTEM PUBLIC "${JSON_INCLUDE}" "${BOOST_INCLUDE}")
target_link_libraries(lightchat_access PUBLIC "${jsoncpp_LIBRARY}")
add_library(lightchat_history STATIC ChatServer/HistoryPage.cpp ChatServer/ApplicationPage.cpp)
target_include_directories(lightchat_history PUBLIC ChatServer)
target_include_directories(lightchat_history SYSTEM PUBLIC "${JSON_INCLUDE}")
target_link_libraries(lightchat_history PUBLIC lightchat_frame "${jsoncpp_LIBRARY}")
target_link_libraries(ChatServer PRIVATE lightchat_frame lightchat_redis lightchat_access lightchat_history)

add_library(lightchat_web STATIC GateServer/WebProtocol.cpp)
target_include_directories(lightchat_web PUBLIC GateServer)
target_include_directories(lightchat_web SYSTEM PUBLIC "${JSON_INCLUDE}")
target_link_libraries(lightchat_web PUBLIC lightchat_frame lightchat_config "${jsoncpp_LIBRARY}")
add_library(lightchat_registration STATIC GateServer/Registration.cpp)
target_include_directories(lightchat_registration PUBLIC GateServer)
target_include_directories(lightchat_registration SYSTEM PUBLIC "${JSON_INCLUDE}")
target_link_libraries(lightchat_registration PUBLIC lightchat_redis "${jsoncpp_LIBRARY}" "${crypt_LIBRARY}")
target_link_libraries(GateServer PRIVATE lightchat_web lightchat_registration)
