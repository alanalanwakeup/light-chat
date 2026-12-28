const host = '127.0.0.1'

function portNumber(value) {
  if (!/^[1-9]\d{3,4}$/.test(value) || +value < 1024 || +value > 65535) throw new Error('端口无效')
  return Number(value)
}

function settings(args, readConfig) {
  const options = {}
  for (const arg of args) {
    const match = /^--(port|file-port)(?:=(.*))?$/.exec(arg)
    if (!match) continue
    const key = match[1] === 'port' ? 'port' : 'filePort'
    if (key in options) throw new Error('重复端口')
    options[key] = portNumber(match[2])
  }
  if (!Object.keys(options).length) {
    const raw = readConfig()
    if (raw === undefined) return { origin: 'http://' + host }
    const config = JSON.parse(raw)
    for (const [key, value] of Object.entries(config)) {
      if (!['port', 'filePort'].includes(key) || !Number.isInteger(value)) throw new Error('配置无效')
      options[key] = portNumber(value)
    }
  }
  const { port, filePort = port } = options
  if (!port) throw new Error('缺少网关端口')
  return { port, filePort, origin: `http://${host}:${port}` }
}

function route({ origin, port, filePort }, method, url) {
  if (!url.startsWith(origin + '/')) return null
  const path = url.slice(origin.length)
  if (method === 'GET') {
    if (path === '/') return { asset: 'index.html' }
    if (/^\/assets\/[\w-]+\.(js|css|png|jpg|svg)$/.test(path)) return { asset: path.slice(1) }
  }
  if (!port) return null
  if (method === 'POST' && ['/user_login', '/user_register', '/reset_pwd', '/get_varifycode'].includes(path)) {
    return { url }
  }
  const upload = method === 'POST' && ['/avatar/upload', '/file/upload/init', '/file/upload/chunk'].includes(path)
  const download = method === 'GET' && (/^\/media\/get\?file_id=avatar_[0-9a-f_]+$/.test(path) ||
    /^\/file\/download\/chunk\?file_id=[0-9a-f-]{36}&offset=\d+$/.test(path))
  return upload || download ? { url: `http://${host}:${filePort}` + path } : null
}

function allowedSocket({ port }, url) {
  const prefix = `ws://${host}:${port}/ws/`
  return !!port && url.startsWith(prefix) && /^[\w-]+$/.test(url.slice(prefix.length))
}

module.exports = { settings, route, allowedSocket }
