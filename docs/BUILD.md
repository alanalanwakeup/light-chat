# TCP 帧测试

目前 [CMake](../CMakeLists.txt) 构建 `lightchat_frame` 静态库和 `tcp_frame_test` 测试程序。库使用 C++17 标准库。测试需要 CMake 3.20 以上和提供 CMake 配置的 GoogleTest 1.12 以上。运行过程不连接 MySQL、Redis 或聊天服务。

## 准备工作目录

先在本机执行[单向同步](SYNC.md)。以下 Bash 命令均在 `wnds-server` 上执行，使用项目独立的依赖、临时文件和构建目录。

```bash
set -eu
umask 077
root=/home/light/experiments/lightchat
cd "$root"
test "$(pwd -P)" = "$root"
test "$(realpath -e src)" = "$root/src"
for dir in deps deps/downloads deps/gtest-1.14.0 build tmp cache; do
    test ! -L "$dir"
    test "$(realpath -m "$dir")" = "$root/$dir"
done
df -h .
test "$(df -PB1 . | awk 'NR==2 {print $4}')" -gt 22548578304
mkdir -p deps/downloads build tmp cache
export TMPDIR="$root/tmp" XDG_CACHE_HOME="$root/cache"
```

## 准备 GoogleTest

当前环境已经解包 GoogleTest 1.14.0，可以直接构建。新环境若使用相同的 Ubuntu 24.04 amd64 软件源，可在同一 Bash 会话执行以下命令。只下载、核对并解包开发包，不修改系统安装。

```bash
(
    cd deps/downloads
    test ! -e ../gtest-1.14.0
    apt-get download libgtest-dev=1.14.0-1
    pkg=libgtest-dev_1.14.0-1_amd64.deb
    sum=$(apt-cache show libgtest-dev=1.14.0-1 | awk '/^SHA256:/ {print $2; exit}')
    printf '%s  %s\n' "$sum" "$pkg" | sha256sum --check -
    dpkg-deb -x "$pkg" ../gtest-1.14.0
)
```

## 构建和验证

```bash
out=$(mktemp -d "$root/build/m13-release-XXXXXXXX")
nice -n 10 cmake -S src -B "$out" \
    -DCMAKE_BUILD_TYPE=Release -DBUILD_TESTING=ON \
    -DCMAKE_PREFIX_PATH="$root/deps/gtest-1.14.0/usr" \
    -DCMAKE_CXX_FLAGS="-Wall -Wextra -Wpedantic -Werror"
nice -n 10 cmake --build "$out" --parallel 2
nice -n 10 ctest --test-dir "$out" --output-on-failure --no-tests=error
```

[测试配置](../tests/CMakeLists.txt) 在 CMake 配置阶段读取[固定样本](../tests/fixtures/tcp_frames.json)，把样本编入测试程序。修改样本后重新构建，CMake 会重新生成测试数据。可复用 `$out` 进行增量构建，或使用上面的命令新建干净目录。只编译帧库时可设 `-DBUILD_TESTING=OFF`，此时无需 GoogleTest。

[单元测试](../tests/unit/TcpFrameTest.cpp) 覆盖完整字节、大端序、UTF-8 字节长度、消息 ID、帧头大小和正文边界。发送和接收共用[帧编解码](../server/ChatServer/TcpFrame.cpp)。测试范围不含异步套接字、消息分发和数据库行为。
