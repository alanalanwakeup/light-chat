import { describe, expect, it, vi } from 'vitest'
import { createRequire } from 'node:module'

const { settings, route, allowedSocket } = createRequire(import.meta.url)('./routes.cjs')
const online = settings(['--port=19080', '--file-port=19081'])

describe('桌面端口', () => {
  it('未指定端口时只读取本地资源', () => {
    const offline = settings([], () => undefined)
    expect(route(offline, 'POST', offline.origin + '/user_login')).toBeNull()
    expect(allowedSocket(offline, 'ws://127.0.0.1/ws/node_a')).toBe(false)
    expect(route(offline, 'GET', offline.origin + '/')).toEqual({ asset: 'index.html' })
  })

  it('读取程序旁的配置，命令行覆盖整份配置，默认共用入口', () => {
    const read = vi.fn(() => '{"port":19080,"filePort":19081}')
    expect(settings([], read)).toEqual(online)
    expect(settings(['--port=19082'], read)).toMatchObject({ port: 19082, filePort: 19082 })
    expect(read).toHaveBeenCalledTimes(1)
  })

  it.each(['0', '-1', '80', '65536', '4200.5', '6543/path', '19080@host', ''])('拒绝端口 %s', port => {
    expect(() => settings(['--port=' + port])).toThrow()
  })

  it('不接受重复参数、缺少主端口、损坏或混入主机地址的配置', () => {
    expect(() => settings(['--port=19080', '--port=19081'])).toThrow()
    expect(() => settings(['--file-port=19080'])).toThrow()
    for (const data of ['{', 'null', '{}', '{"port":19080,"host":"example.com"}', '{"port":1234,"filePort":0}']) {
      expect(() => settings([], () => data)).toThrow()
    }
  })
})

describe('桌面请求', () => {
  const origin = 'http://127.0.0.1:19080'
  const id = '00000000-0000-4000-8000-000000000000'
  it('只加载内置首页与构建资源', () => {
    expect(route(online, 'GET', origin + '/assets/main-1.js')).toEqual({ asset: 'assets/main-1.js' })
    for (const path of ['/main.cjs', '/assets/../main.cjs', '/assets/%2fetc.js', '/assets/x.js?x', '/assets/.env']) {
      expect(route(online, 'GET', origin + path)).toBeNull()
    }
  })

  it('区分网关和文件请求', () => {
    for (const path of ['/user_login', '/user_register', '/reset_pwd', '/get_varifycode']) {
      expect(route(online, 'POST', origin + path)).toEqual({ url: origin + path })
    }
    for (const path of ['/avatar/upload', '/file/upload/init', '/file/upload/chunk']) {
      expect(route(online, 'POST', origin + path)).toEqual({ url: 'http://127.0.0.1:19081' + path })
    }
    for (const path of ['/media/get?file_id=avatar_1_abc', '/file/download/chunk?file_id=' + id + '&offset=0']) {
      expect(route(online, 'GET', origin + path)).toEqual({ url: 'http://127.0.0.1:19081' + path })
    }
  })

  it('拒绝其他来源、额外参数和错误方法', () => {
    expect(route(online, 'POST', 'http://127.0.0.1:19081/user_login')).toBeNull()
    expect(route(online, 'GET', 'https://example.org/')).toBeNull()
    expect(route(online, 'GET', origin + '/user_login')).toBeNull()
    expect(route(online, 'POST', origin + '/user_login?next=x')).toBeNull()
    expect(route(online, 'GET', origin + '/media/get?file_id=avatar_1&x')).toBeNull()
  })

  it('只允许当前入口的节点路径', () => {
    expect(allowedSocket(online, 'ws://127.0.0.1:19080/ws/node_b')).toBe(true)
    for (const url of ['ws://example.org/ws/node_b', 'ws://127.0.0.1:19081/ws/node_b',
      'ws://127.0.0.1:19080/ws/node_a?extra', 'ws://127.0.0.1:19080/ws/../']) {
      expect(allowedSocket(online, url)).toBe(false)
    }
  })
})
