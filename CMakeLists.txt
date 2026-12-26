cmake_minimum_required(VERSION 3.20)
project(LightChat LANGUAGES CXX)

set(CMAKE_CXX_EXTENSIONS OFF)

add_library(lightchat_frame STATIC server/ChatServer/TcpFrame.cpp)
target_include_directories(lightchat_frame PUBLIC server/ChatServer)
target_compile_features(lightchat_frame PUBLIC cxx_std_17)

include(CTest)
if(BUILD_TESTING)
    add_subdirectory(tests)
endif()
