find_package(GTest 1.12 CONFIG REQUIRED)
include(GoogleTest)

# 配置时将旧客户端样本编入测试，测试运行时不需要访问源码目录。
set(samples "${CMAKE_CURRENT_SOURCE_DIR}/fixtures/tcp_frames.json")
set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS "${samples}")
file(READ "${samples}" json)
set(frames "")
set(headers "")

string(JSON count LENGTH "${json}" frames)
math(EXPR last "${count} - 1")
foreach(i RANGE ${last})
    string(JSON id GET "${json}" frames ${i} id)
    string(JSON body GET "${json}" frames ${i} body)
    string(JSON hex GET "${json}" frames ${i} hex)
    string(APPEND frames "    {${id}, R\"sample(${body})sample\", \"${hex}\"},\n")
endforeach()

string(JSON count LENGTH "${json}" headers)
math(EXPR last "${count} - 1")
foreach(i RANGE ${last})
    string(JSON hex GET "${json}" headers ${i} hex)
    string(JSON length GET "${json}" headers ${i} length)
    string(JSON expected GET "${json}" headers ${i} expected)
    if(NOT expected MATCHES "^(read_body|reject)$")
        message(FATAL_ERROR "未知的帧头预期结果 ${expected}")
    endif()
    string(APPEND headers "    {\"${hex}\", ${length}, \"${expected}\"},\n")
endforeach()

file(CONFIGURE OUTPUT tcp_samples.inc CONTENT [=[
constexpr FrameSample frames[] = {
@frames@};
constexpr HeaderSample headers[] = {
@headers@};
]=] @ONLY)

add_executable(tcp_frame_test unit/TcpFrameTest.cpp)
target_include_directories(tcp_frame_test PRIVATE "${CMAKE_CURRENT_BINARY_DIR}")
target_link_libraries(tcp_frame_test PRIVATE lightchat_frame GTest::gtest_main)
gtest_discover_tests(tcp_frame_test NO_PRETTY_VALUES)

if(LIGHTCHAT_SERVERS)
    add_executable(chat_node_test unit/ChatNodeTest.cpp)
    target_compile_features(chat_node_test PRIVATE cxx_std_17)
    target_include_directories(chat_node_test PRIVATE "${PROJECT_SOURCE_DIR}/server/ChatServer")
    target_link_libraries(chat_node_test PRIVATE GTest::gtest_main)
    gtest_discover_tests(chat_node_test)

    add_executable(verification_test unit/VerificationTest.cpp)
    target_link_libraries(verification_test PRIVATE lightchat_config GTest::gtest_main)
    gtest_discover_tests(verification_test)

    add_executable(registration_test unit/RegistrationTest.cpp)
    target_link_libraries(registration_test PRIVATE lightchat_registration GTest::gtest_main)
    gtest_discover_tests(registration_test)

    add_executable(avatar_test unit/AvatarTest.cpp)
    target_link_libraries(avatar_test PRIVATE lightchat_file GTest::gtest_main)
    gtest_discover_tests(avatar_test)

    add_executable(upload_test unit/UploadTest.cpp)
    target_link_libraries(upload_test PRIVATE lightchat_file GTest::gtest_main)
    gtest_discover_tests(upload_test)

    add_executable(access_test unit/AccessTest.cpp)
    target_link_libraries(access_test PRIVATE lightchat_access GTest::gtest_main)
    gtest_discover_tests(access_test)

    add_executable(history_page_test unit/HistoryPageTest.cpp unit/ApplicationPageTest.cpp)
    target_link_libraries(history_page_test PRIVATE lightchat_history GTest::gtest_main)
    gtest_discover_tests(history_page_test)

    add_executable(web_protocol_test unit/WebProtocolTest.cpp)
    target_link_libraries(web_protocol_test PRIVATE lightchat_web GTest::gtest_main)
    gtest_discover_tests(web_protocol_test)
endif()
