import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { setTimeout as delay } from 'node:timers/promises'
import { preview } from 'vite'

const input = JSON.parse(readFileSync(0, 'utf8'))
const { chromium } = createRequire(input.review + '/package.json')('playwright')
const server = await preview({
  logLevel: 'silent',
  preview: { host: '127.0.0.1', port: input.port, strictPort: true },
})
const sockets = new Map()
const newRemark = '同桌 🌙'
const beforeDisconnect = input.messages.slice(0, -2)
let leftBeats = 0
let rightBeats = 0
server.httpServer.on('upgrade', (request, socket) => {
  if (request.url.startsWith('/ws/')) {
    sockets.set(socket, request.url)
    socket.once('close', () => sockets.delete(socket))
  }
})

function verifyRoutes() {
  const expected = input.twoNodes ? ['/ws/node_a', '/ws/node_b'] : ['/ws/node_a', '/ws/node_a']
  assert.deepEqual([...sockets.values()].sort(), expected)
}

let errors = 0
const button = (page, name) => page.getByRole('button', { name, exact: typeof name === 'string' })
const visible = locator => locator.waitFor({ state: 'visible' })
const click = (page, name) => button(page, name).click()
const step = n => console.log('STEP ' + n)
const shot = (page, name) => page.screenshot({ path: input.screens + '/' + name + '.png' })

async function login(page, name, password) {
  await page.getByLabel('邮箱', { exact: true }).fill(name + '@example.invalid')
  await page.getByLabel('密码', { exact: true }).fill(password)
  await click(page, '登录')
}

async function home(page, name, remark) {
  await visible(page.getByRole('heading', { name: remark, level: 2, exact: true }))
  await click(page, '账号设置')
  await visible(page.locator('.popup-content').getByText(name, { exact: true }))
  await page.keyboard.press('Escape')
  await button(page, '退出登录').waitFor({ state: 'hidden' })
  await visible(page.getByRole('region', { name: '与' + remark + '的对话' }))
  assert.equal(await page.locator('.thread').count(), 1)
  assert.equal(await page.getByLabel('搜索会话').inputValue(), '')
  assert.equal(await page.getByLabel('消息草稿').inputValue(), '')
  assert(await button(page, '发送消息').isDisabled())
}

async function verifyProfile(page, title, name, handle, sex) {
  const identity = page.locator('.identity')
  await visible(identity.getByRole('heading', { name: title, exact: true }))
  await page.getByText('正在核对好友关系…').waitFor({ state: 'hidden' })
  assert(await button(page, '发消息').isEnabled())
  await visible(identity.getByText('性别' + sex, { exact: true }))
  assert.deepEqual(await identity.locator('dt, dd').allTextContents(), ['名字', name, 'LightChat ID', handle])
  assert(await page.locator('.details').evaluate(el => el.scrollWidth <= el.clientWidth))
}

async function openRemark(page, current) {
  const more = button(page, '更多操作')
  await visible(more)
  assert(await more.evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight))
  await more.click()
  await click(page, '修改备注')
  const dialog = page.getByRole('dialog', { name: '修改备注' })
  const input = dialog.getByRole('textbox', { name: '备注' })
  await visible(input)
  assert.equal(await input.inputValue(), current)
  assert(await input.evaluate(el => document.activeElement === el))
  assert(await dialog.evaluate(el => el.matches(':modal') && el.scrollWidth <= el.clientWidth))
  return input
}

async function application(page, from, to) {
  const dialog = page.getByRole('dialog', { name: '申请添加好友' })
  await visible(dialog)
  const message = dialog.getByRole('textbox', { name: '验证消息' })
  const remark = dialog.getByRole('textbox', { name: '备注名' })
  assert.equal(await message.inputValue(), '我是 ' + from)
  assert.equal(await remark.inputValue(), to)
  assert(await message.evaluate(el => el === document.activeElement))
  assert(await dialog.evaluate(el => el.matches(':modal') && el.scrollWidth <= el.clientWidth &&
    el.getBoundingClientRect().right <= innerWidth))
  return { dialog, message, remark }
}

async function signedOut(page, name, remark) {
  await visible(button(page, '登录'))
  assert.equal(await page.locator('.inbox').count(), 0)
  assert.equal(await page.getByText(name, { exact: true }).count(), 0)
  assert.equal(await page.getByText(remark, { exact: true }).count(), 0)
  assert.equal(await page.getByLabel('密码', { exact: true }).inputValue(), '')
}

async function send(page, text, enter = false) {
  const draft = page.getByLabel('消息草稿')
  await draft.fill(text)
  await page.getByText('正在核对好友关系…').waitFor({ state: 'hidden' })
  if (enter) await draft.press('Enter')
  else await click(page, '发送消息')
  assert.equal(await draft.inputValue(), '')
}

async function verifyMessages(left, right) {
  const [first, reply, last] = input.messages
  const log = page => page.getByRole('log')
  const bubble = (page, text) => log(page).getByText(text, { exact: true })
  const sent = page => log(page).getByText('已发送', { exact: true })
  await click(right, /乙/)
  await send(left, first, true)
  await visible(log(left).getByText('发送中…'))
  await visible(bubble(right, first))
  assert.equal(await sent(left).count(), 0)
  step(15)

  await button(left, '重试').waitFor({ state: 'visible', timeout: 20000 })
  await visible(log(left).getByText('确认超时'))
  await click(left, '重试')
  await visible(sent(left))
  await visible(bubble(left, first))
  assert.equal(await button(left, '重试').count(), 0)
  step(16)

  // 两端再各发一条，确保在最后一次检查前已经处理过重试推送和两次确认。
  await send(right, reply)
  await visible(sent(right))
  await visible(bubble(left, reply))
  await send(left, last)
  await visible(sent(left).nth(1))
  await visible(bubble(right, last))
  for (const page of [left, right]) {
    assert.deepEqual(await log(page).locator('p').allTextContents(), input.messages.slice(0, 3))
    await page.locator('.thread .unread').waitFor({ state: 'detached' })
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  }
  await click(right, '返回会话列表')
  await visible(button(right, /乙/))
  step(17)
}

async function verifyHistory(left, right) {
  // 八号停留在窄屏会话列表，收到推送时不应提交已读。
  for (const text of beforeDisconnect.slice(3)) await send(left, text)
  await visible(left.getByRole('log').getByText('已发送', { exact: true }).nth(beforeDisconnect.length - 2))
  await visible(right.getByLabel('10 条未读'))
  step(19)

  await right.reload()
  await login(right, 'eight', input.eight)
  await visible(right.getByLabel('10 条未读'))
  await click(right, /乙/)
  const log = right.getByRole('log')
  await visible(log.getByText(beforeDisconnect.at(-1), { exact: true }))
  assert.deepEqual(await log.locator('p').allTextContents(), beforeDisconnect)
  await right.locator('.thread .unread').waitFor({ state: 'detached' })
  step(20)

  await click(right, '返回会话列表')
  await visible(button(right, /乙/))
  assert.equal(await right.locator('.unread').count(), 0)
}

async function verifyHeartbeat() {
  const original = [...sockets.keys()]
  assert.equal(original.length, 2)
  if (input.idle) {
    const startLeft = leftBeats
    const startRight = rightBeats
    await delay(62000)
    assert(leftBeats - startLeft >= 3 && rightBeats - startRight >= 3)
    assert(original.every(socket => sockets.has(socket)))
    console.log('IDLE OK')
  }
  for (let i = 0; i < 250 && !leftBeats; i++) await delay(100)
  assert(leftBeats > 0)
  step(22)
}

async function verifyReconnect(left, right, pages, cursors, pushes) {
  const [offline, reply] = input.messages.slice(-2)
  // 八号刚刷新过页面，对应最后一条 WebSocket。只断开它，七号保持在线。
  const receiver = [...sockets.keys()].at(-1)
  const last = pages.at(-1).last
  const count = pushes.length
  await click(right, /乙/)
  const draft = right.getByLabel('消息草稿')
  await draft.fill(reply)
  await right.context().setOffline(true)
  receiver.destroy()
  await visible(right.getByText('正在重连，草稿已保留'))
  assert(await button(right, '发送消息').isDisabled())
  await send(left, offline)
  const sent = left.getByRole('log').getByText('已发送', { exact: true })
  await visible(sent.nth(beforeDisconnect.length - 1))
  step(23)

  await right.context().setOffline(false)
  const log = right.getByRole('log')
  await visible(log.getByText(offline, { exact: true }))
  assert.equal(await draft.inputValue(), reply)
  assert.deepEqual(await log.locator('p').allTextContents(), input.messages.slice(0, -1))
  assert.equal(pushes.length, count)
  assert.equal(cursors.at(-1), last)
  assert.equal(pages.at(-1).size, 1)
  await right.locator('.thread .unread').waitFor({ state: 'detached' })
  step(24)
  await click(right, '发送消息')
  await visible(log.getByText('已发送', { exact: true }).nth(1))
  await visible(left.getByRole('log').getByText(reply, { exact: true }))
  for (const page of [left, right]) {
    assert.deepEqual(await page.getByRole('log').locator('p').allTextContents(), input.messages)
    await page.locator('.thread .unread').waitFor({ state: 'detached' })
  }
  await click(right, '返回会话列表')
  step(25)
}

async function verifyFirstChat(left, right) {
  await signedOut(right, '八号', '乙')
  for (let i = 0; i < 80 && sockets.size; i++) await delay(50)
  assert.equal(sockets.size, 0)
  await login(right, 'seven', input.seven)
  await home(right, '七号', newRemark)
  await visible(button(right, /同桌 🌙/))
  step(30)
  const draft = right.getByLabel('消息草稿')
  await draft.fill('旧会话草稿')
  await login(left, 'ten', input.ten)
  await visible(left.getByText('暂无会话', { exact: true }))
  verifyRoutes()
  await click(left, '联系人')
  assert.equal(await button(left, '新的朋友').getAttribute('aria-expanded'), 'false')
  assert.equal(await button(left, '联系人分组').getAttribute('aria-expanded'), 'false')
  await click(left, '新的朋友')
  await visible(button(left, /八号.*等待验证/))
  assert.equal(await left.locator('.application').count(), 11)
  assert.equal(await left.getByLabel('10 条待处理好友申请').count(), 2)
  await click(left, /八号.*等待验证/)
  const details = left.getByRole('region', { name: '申请详情' })
  await visible(details.getByText('我是 八号', { exact: true }))
  await visible(details.getByText('好友验证', { exact: true }))
  assert.equal(await button(left, '发消息').count(), 0)
  await shot(left, 'applications')
  await click(left, /七号.*已添加/)
  await verifyProfile(left, '七号', '七号', 'demoseven', '男')
  await click(left, '联系人分组')
  assert.equal(await left.locator('.contact').count(), 2)
  await click(left, '新的朋友')
  assert.equal(await left.locator('.application').count(), 0)
  step(39)
  await click(left, /八号.*@demoeight/)
  await visible(left.getByText('好友关系已失效，无法发送消息'))
  assert(await button(left, '发消息').isDisabled())
  assert.equal(await button(left, '更多操作').count(), 0)
  step(31)

  const find = left.getByLabel('搜索联系人')
  await find.fill('8')
  await find.press('Enter')
  const edit = await application(left, 'Ten', '八号')
  await click(left, '取消')
  await edit.dialog.waitFor({ state: 'hidden' })
  await visible(left.getByText('还不是好友'))
  await find.fill('demoseven')
  await find.press('Enter')
  await visible(left.getByRole('region', { name: '与七号的对话' }))
  assert.equal(await left.locator('.thread').count(), 1)
  await click(left, '联系人')
  await click(left, /七号.*@demoseven/)
  await click(left, '发消息')
  await visible(left.getByRole('region', { name: '与七号的对话' }))
  assert.equal(await left.locator('.thread').count(), 1)
  step(32)

  const [first, reply] = input.firstMessages
  await send(left, first, true)
  await visible(right.getByLabel('1 条未读', { exact: true }))
  assert.equal(await right.locator('.thread').count(), 2)
  assert.equal(await draft.inputValue(), '旧会话草稿')
  await visible(right.getByRole('region', { name: '与' + newRemark + '的对话' }))
  await visible(button(right, /Ten/).getByText(first, { exact: true }))
  step(33)

  await click(right, /Ten/)
  await visible(right.getByRole('log').getByText(first, { exact: true }))
  await right.locator('.unread').waitFor({ state: 'detached' })
  assert.equal(await draft.inputValue(), '')
  await send(right, reply)
  await visible(left.getByRole('log').getByText(reply, { exact: true }))
  await visible(right.getByRole('log').getByText('已发送', { exact: true }))
  for (const page of [left, right]) {
    await page.locator('.unread').waitFor({ state: 'detached' })
    assert.deepEqual(await page.getByRole('log').locator('p').allTextContents(), input.firstMessages)
  }
  await click(right, /同桌 🌙/)
  assert.equal(await draft.inputValue(), '旧会话草稿')
  verifyRoutes()
  step(34)
}

async function verifyFriendNotices(left, right) {
  // 十号继续停留在与七号的私聊。八号重新登录，更新之前离线提交的申请。
  await click(right, '账号设置')
  await click(right, '退出登录')
  await signedOut(right, '七号', newRemark)
  for (let i = 0; i < 80 && sockets.size > 1; i++) await delay(50)
  await login(right, 'eight', input.eight)
  await home(right, '八号', '乙')
  verifyRoutes()

  const search = right.getByLabel('搜索会话')
  const notice = left.getByLabel('好友申请通知', { exact: true })
  async function apply(text) {
    await search.fill('demoten')
    await search.press('Enter')
    const form = await application(right, '八号', 'Ten')
    await form.message.fill(text)
    await form.remark.fill('私人备注')
    await click(right, '确认')
    await visible(right.getByText('好友申请已发送'))
    await visible(notice.getByText(text, { exact: true }))
    assert.equal(await notice.count(), 1)
    assert.equal(await notice.locator('strong').textContent(), '八号 请求添加好友')
    assert.equal(await left.getByText('私人备注').count(), 0)
  }

  const draft = left.getByLabel('消息草稿')
  await draft.fill('保留草稿')
  await apply('你好 🌙')
  await visible(left.getByRole('region', { name: '与七号的对话' }))
  assert.equal(await draft.inputValue(), '保留草稿')
  assert.equal(await left.locator('.thread').count(), 1)
  await click(left, '联系人')
  await click(left, /七号.*@demoseven/)
  await left.getByText('正在核对好友关系…').waitFor({ state: 'hidden' })
  await shot(left, 'friend-notice')
  // 用同一列表中的副本测量长名字，保留原通知和真实的申请人信息。
  assert(await notice.evaluate(el => {
    const copy = el.cloneNode(true)
    const name = copy.querySelector('bdi')
    name.textContent = '长名字'.repeat(40)
    el.after(copy)
    const line = copy.querySelector('strong')
    const fits = name.clientWidth > 0 && name.clientWidth < name.scrollWidth && line.scrollWidth <= line.clientWidth
    copy.remove()
    return fits
  }))
  step(36)

  await left.setViewportSize({ width: 390, height: 844 })
  await apply('第二次申请')
  assert.equal(await notice.getByText('你好 🌙', { exact: true }).count(), 0)
  await visible(left.getByRole('heading', { name: '联系人资料' }))
  assert(await notice.evaluate(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth))
  await shot(left, 'mobile-friend-notice')
  await click(left, '关闭好友申请通知')
  await notice.waitFor({ state: 'detached' })
  await click(left, '返回联系人列表')
  await click(left, '新的朋友')
  assert.equal(await left.getByLabel('10 条待处理好友申请').count(), 2)
  assert.equal(await left.locator('.application').count(), 11)
  await click(left, /八号.*第二次申请.*等待验证/)
  const details = left.getByRole('region', { name: '申请详情' })
  await visible(details.getByText('第二次申请', { exact: true }))
  await visible(details.getByText('性别女', { exact: true }))
  assert(await details.evaluate(el => el.scrollWidth <= el.clientWidth))
  await shot(left, 'mobile-applications')
  await click(left, '返回联系人列表')
  step(40)
  await click(left, '会话')
  await click(left, /七号/)
  assert.equal(await draft.inputValue(), '保留草稿')
  verifyRoutes()
  step(37)
}

async function check(browser) {
  const options = { viewport: { width: 1280, height: 800 }, locale: 'zh-CN' }
  const [left, right] = await Promise.all([browser.newPage(options), browser.newPage(options)])
  assert.notEqual(left.context(), right.context())
  // 暂扣首次查找应答和第一次消息确认，所有请求均经真实网关到达 ChatServer。
  let firstPage = false
  const applicationPages = []
  const requests = []
  let releaseSearch
  let confirmations = 0
  let offlineNotice = false
  await left.routeWebSocket('**/ws/*', client => {
    const upstream = client.connectToServer()
    let held
    upstream.onMessage(frame => {
      const { id, body } = JSON.parse(frame)
      if (id === 1011) requests.push(body)
      if (id === 1006 && body.uid === 10) {
        firstPage = body.apply_more && body.apply_list?.length === 10 &&
          body.apply_list.every(item => !('remark' in item) && !('request_remark' in item))
      }
      if (id === 1048 && body.uid === 10) {
        const [entry] = body.apply_list ?? []
        applicationPages.push(firstPage && body.apply_more === false && body.apply_list?.length === 1 &&
          entry?.uid === 8 && entry.status === 0 && !('remark' in entry) && !('request_remark' in entry) && entry.desc)
      }
      if (id === 1008 && !releaseSearch) {
        releaseSearch = () => client.send(frame)
        return
      }
      if (id === 1024 && body.error === 0) leftBeats++
      if (id === 1021 && body.uid === 8 && body.error === 0) offlineNotice = true
      if (id !== 1018) return client.send(frame)
      confirmations++
      if (confirmations === 1) {
        held = frame
        return
      }
      client.send(frame)
      if (held) {
        client.send(held)
        held = undefined
      }
    })
  })
  const pushes = []
  const cursors = []
  const pages = []
  right.on('websocket', socket => {
    socket.on('framesent', ({ payload }) => {
      const { id, body } = JSON.parse(payload)
      if (id === 1029) cursors.push(body.message_id)
    })
    socket.on('framereceived', ({ payload }) => {
      const { id, body } = JSON.parse(payload)
      if (id === 1024 && body.error === 0) rightBeats++
      if (id === 1019) pushes.push(body.chat_datas[0].message_id)
      if (id === 1030) pages.push({ size: body.chat_datas?.length ?? 0, last: body.last_message_id })
    })
  })
  for (const page of [left, right]) {
    page.setDefaultTimeout(8000)
    page.on('pageerror', () => errors++)
    await page.goto(input.origin)
    await visible(button(page, '登录'))
  }
  assert.equal(await left.locator('.login').evaluate(el => el.offsetWidth), 300)
  await left.locator('.login-picture').evaluate(image => image.decode())
  await shot(left, 'login')
  step(1)
  await Promise.all([login(left, 'seven', input.seven), login(right, 'eight', input.eight)])
  await home(left, '七号', '甲')
  await home(right, '八号', '乙')
  verifyRoutes()
  assert.deepEqual(await left.locator('.sidebar, aside').evaluateAll(nodes => nodes.map(el => el.offsetWidth)), [56, 250])
  await left.locator('.avatar').evaluateAll(images => Promise.all(images.map(image => image.decode())))
  await shot(left, 'inbox')
  step(2)

  const search = left.getByLabel('搜索会话')
  await search.fill('甲')
  await visible(button(left, /甲/))
  assert.equal(releaseSearch, undefined)
  await search.fill('  demoeight  ')
  await click(left, '查找 LightChat ID')
  for (let i = 0; i < 80 && !releaseSearch; i++) await delay(50)
  assert(releaseSearch)
  await search.fill('demoeig')
  await search.press('Enter')
  releaseSearch()
  await visible(left.getByText('无法找到该用户'))
  assert.equal(await search.inputValue(), 'demoeig')
  step(3)
  await search.fill('demoseven')
  await click(left, '查找 LightChat ID')
  await visible(left.getByText('不能添加自己'))
  await search.fill('00000008')
  await search.press('Enter')
  const apply = await application(left, '七号', '十一号')
  await shot(left, 'apply')
  await apply.remark.fill('临时')
  await click(left, '取消')
  await apply.dialog.waitFor({ state: 'hidden' })
  await visible(left.getByText('十一号', { exact: true }))
  await visible(left.getByText('LightChat ID 00000008'))
  await visible(left.getByText('还不是好友'))
  assert.equal(await left.getByText('没有匹配的会话').count(), 0)
  await shot(left, 'search')
  step(4)

  await click(left, '添加好友')
  await application(left, '七号', '十一号')
  await apply.message.fill('好'.repeat(85) + 'a')
  await click(left, '确认')
  await visible(apply.dialog.getByText('验证消息不能超过 255 字节'))
  await apply.message.fill('模拟写入失败')
  await apply.remark.fill(' 同桌 ')
  await click(left, '确认')
  await visible(apply.dialog.getByText('申请发送失败，请重试'))
  assert.equal(await apply.message.inputValue(), '模拟写入失败')
  assert.equal(await apply.remark.inputValue(), ' 同桌 ')
  step(5)
  await apply.message.fill('　你好 🌙 ')
  await apply.message.press('Enter')
  await visible(left.getByText('好友申请已发送'))
  assert.equal(await left.locator('.thread').count(), 0)
  step(6)
  await search.fill('008')
  await search.press('Enter')
  await visible(left.getByRole('region', { name: '与甲的对话' }))
  assert.equal(await search.inputValue(), '')
  assert.equal(await left.locator('.thread').count(), 1)
  step(7)

  await click(left, '联系人')
  await click(right, '联系人')
  await click(left, '联系人分组')
  await click(right, '联系人分组')
  await visible(button(left, /甲.*@demoeight/))
  await visible(button(right, /乙.*@demoseven/))
  assert.equal(await left.locator('.thread').count(), 2)
  assert.equal(await right.locator('.thread').count(), 1)
  await click(left, /甲.*@demoeight/)
  await verifyProfile(left, '甲', '八号', 'demoeight', '女')
  await verifyProfile(right, '乙', '七号', 'demoseven', '男')
  await shot(right, 'contacts')
  step(8)
  await click(left, /Ten/)
  await verifyProfile(left, 'Ten', 'Ten', 'demoten', '未知')
  await openRemark(left, '')
  await click(left, '取消')
  step(9)

  await left.getByLabel('搜索联系人').fill('甲')
  await click(left, /甲.*@demoeight/)
  const remark = await openRemark(left, '甲')
  await shot(left, 'remark')
  await remark.fill('　 ')
  await click(left, '确定')
  await visible(left.getByText('备注不能为空'))
  await remark.fill('好'.repeat(85) + 'a')
  await click(left, '确定')
  await visible(left.getByText('备注不能超过 255 字节'))
  await remark.fill('　' + newRemark + ' ')
  await remark.press('Enter')
  await verifyProfile(left, newRemark, '八号', 'demoeight', '女')
  await visible(button(left, /同桌 🌙.*@demoeight/))
  assert.equal(await left.getByLabel('搜索联系人').inputValue(), '')
  await verifyProfile(right, '乙', '七号', 'demoseven', '男')
  step(10)
  await click(left, '发消息')
  await home(left, '七号', newRemark)
  await visible(button(left, /同桌 🌙/))
  step(11)

  await right.setViewportSize({ width: 390, height: 844 })
  await click(right, /乙.*@demoseven/)
  await verifyProfile(right, '乙', '七号', 'demoseven', '男')
  await shot(right, 'mobile-contacts')
  const cancel = await openRemark(right, '乙')
  await cancel.fill('不保存')
  await shot(right, 'mobile-remark')
  await cancel.press('Escape')
  await right.getByRole('dialog').waitFor({ state: 'hidden' })
  await verifyProfile(right, '乙', '七号', 'demoseven', '男')
  await click(right, '返回联系人列表')
  const find = right.getByLabel('搜索联系人')
  await find.fill('demoten')
  await click(right, '查找 LightChat ID')
  const mobile = await application(right, '八号', 'Ten')
  await shot(right, 'mobile-apply')
  await mobile.message.press('Escape')
  await mobile.dialog.waitFor({ state: 'hidden' })
  await visible(right.getByText('LightChat ID demoten'))
  assert(await right.locator('.lookup').evaluate(el => el.scrollWidth <= el.clientWidth))
  assert.equal(await right.getByText('没有匹配的联系人').count(), 0)
  await shot(right, 'mobile-search')
  await click(right, '添加好友')
  await mobile.message.fill('')
  await mobile.remark.fill('　')
  await click(right, '确认')
  await visible(right.getByText('好友申请已发送'))
  step(12)
  await find.fill('demoseven')
  await find.press('Enter')
  await visible(right.getByRole('region', { name: '与乙的对话' }))
  await click(right, '返回会话列表')
  assert.equal(await right.getByLabel('搜索会话').inputValue(), '')
  await click(right, '联系人')
  step(13)
  await click(right, /乙.*@demoseven/)
  await click(right, '发消息')
  await visible(right.getByRole('region', { name: '与乙的对话' }))
  assert(await right.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await shot(right, 'mobile')
  await click(right, '表情')
  await click(right, '🙂')
  const draft = right.getByLabel('消息草稿')
  assert.equal(await draft.inputValue(), '🙂')
  assert(await draft.evaluate(el => document.activeElement === el))
  await draft.fill('')
  await click(right, '返回会话列表')
  await visible(right.getByLabel('搜索会话'))
  assert.equal(await right.locator('.thread').getByText(/草稿/).count(), 0)
  step(14)

  await verifyMessages(left, right)
  assert.equal(confirmations, 3)
  assert.equal(pushes.length, 3)
  assert.equal(pushes[0], pushes[1])
  assert.notEqual(pushes[0], pushes[2])
  assert.equal(cursors.at(-1), pushes[0])
  assert.equal(pages.at(-1).last, pushes[2])
  step(18)
  await verifyHistory(left, right)
  verifyRoutes()
  assert.deepEqual(pages.slice(-2).map(page => page.size), [10, 3])
  assert.deepEqual(cursors.slice(-2), [0, pages.at(-2).last])
  step(21)
  await verifyHeartbeat()
  await verifyReconnect(left, right, pages, cursors, pushes)
  verifyRoutes()
  if (input.twoNodes) console.log('NODES OK')
  await left.getByLabel('搜索会话').fill(newRemark)
  await left.getByLabel('消息草稿').fill('临时草稿')
  await click(left, '账号设置')
  await click(left, '退出登录')
  await signedOut(left, '七号', newRemark)
  await login(left, 'seven', input.eight)
  await visible(left.getByRole('alert'))
  await signedOut(left, '七号', newRemark)
  step(26)

  await right.context().setOffline(true)
  for (const socket of sockets.keys()) socket.destroy()
  await visible(right.getByText('正在重连…', { exact: true }))
  await click(right, '账号设置')
  await click(right, '退出登录')
  await right.context().setOffline(false)
  await signedOut(right, '八号', '乙')
  step(27)
  await login(left, 'eight', input.eight)
  await home(left, '八号', '乙')
  await visible(left.getByRole('log').getByText(input.messages.at(-1), { exact: true }))
  assert.deepEqual(await left.getByRole('log').locator('p').allTextContents(), input.messages)
  assert.equal(await left.locator('.unread').count(), 0)
  step(28)

  // 只剩左侧八号在线。双节点时右侧再次登录八号应优先分配到另一节点。
  assert.equal(sockets.size, 1)
  const [original] = sockets.values()
  await right.setViewportSize(options.viewport)
  await login(right, 'eight', input.eight)
  await home(right, '八号', '乙')
  await signedOut(left, '八号', '乙')
  await visible(left.getByText('连接已断开，请重新登录。', { exact: true }))
  assert(offlineNotice)
  await visible(right.getByRole('log').getByText(input.messages.at(-1), { exact: true }))
  assert.deepEqual(await right.getByRole('log').locator('p').allTextContents(), input.messages)
  assert.equal(sockets.size, 1)
  const [replacement] = sockets.values()
  assert.equal(original !== replacement, input.twoNodes)
  await click(right, '账号设置')
  await click(right, '退出登录')
  step(29)
  await verifyFirstChat(left, right)
  assert.deepEqual(applicationPages, ['我是 八号'])
  step(35)
  await verifyFriendNotices(left, right)
  assert.deepEqual(requests, ['你好 🌙', '第二次申请'].map(desc => ({
    error: 0, applyuid: 8, name: '八号', desc, lightchat_id: 'demoeight', sex: 2, icon: '',
  })))
  step(38)
  await left.reload()
  await login(left, 'ten', input.ten)
  await click(left, '联系人')
  await click(left, '新的朋友')
  await visible(button(left, /八号.*第二次申请.*等待验证/))
  assert.deepEqual(applicationPages, ['我是 八号', '第二次申请'])
  assert.equal(await left.getByLabel('10 条待处理好友申请').count(), 2)
  assert.equal(await left.locator('.friend-notice').count(), 0)
  await click(left, '账号设置')
  await click(left, '退出登录')
  await visible(button(left, '登录'))
  await login(left, 'seven', input.seven)
  await click(left, '联系人')
  await click(left, '新的朋友')
  await visible(left.getByText('暂无好友申请', { exact: true }))
  assert.equal(await left.locator('.apply-count, .application').count(), 0)
  step(41)
  assert.equal(errors, 0)
  step(42)
}

let browser
try {
  browser = await chromium.launch()
  await check(browser)
} finally {
  await browser?.close()
  await server.close()
}
