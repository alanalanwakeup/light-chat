import assert from 'node:assert/strict'
import { readFileSync, readSync } from 'node:fs'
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
const leftReads = []
const rightReads = []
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

async function verifyTotal(page, count) {
  // 窄屏进入详情时整个侧栏隐藏，仍应跟随会话行更新。
  const chats = page.locator('.sidebar .chats')
  assert.equal(await chats.getAttribute('aria-description'), count ? '共 ' + count + ' 条未读消息' : null)
  const badge = chats.locator('.chat-count')
  if (!count) return assert.equal(await badge.count(), 0)
  assert.equal(await badge.textContent(), count > 99 ? '99+' : String(count))
  if (await chats.isVisible()) {
    await visible(badge)
    const box = await badge.boundingBox()
    const bar = await page.locator('.sidebar').boundingBox()
    assert.equal(box.height, 18)
    assert.equal(box.width, count < 10 ? 18 : count < 100 ? 24 : 30)
    assert(box.x >= bar.x && box.x + box.width <= bar.x + bar.width)
    assert(await badge.evaluate(el => el.scrollWidth <= el.clientWidth))
  }
}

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
  await verifyTotal(right, 10)
  step(19)

  await right.reload()
  await login(right, 'eight', input.eight)
  await visible(right.getByLabel('10 条未读'))
  await verifyTotal(right, 10)
  await click(right, /乙/)
  const log = right.getByRole('log')
  await visible(log.getByText(beforeDisconnect.at(-1), { exact: true }))
  assert.deepEqual(await log.locator('p').allTextContents(), beforeDisconnect)
  await right.locator('.thread .unread').waitFor({ state: 'detached' })
  step(20)

  await click(right, '返回会话列表')
  await visible(button(right, /乙/))
  assert.equal(await right.locator('.unread').count(), 0)
  await verifyTotal(right, 0)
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
  // 等待打开会话时的关系查询结束。先让浏览器收到断开事件，再阻止下一次连接。
  await visible(right.locator('button[aria-label="发送消息"]:enabled'))
  receiver.destroy()
  await visible(right.getByText('正在重连，草稿已保留'))
  await right.context().setOffline(true)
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
  assert.equal(await right.locator('.login, .reconnecting').count(), 0)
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
  assert.equal(await button(left, '发消息').count(), 0)
  await visible(button(left, '重新添加到通讯录'))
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

async function verifyApproval(left, right, approvals, applicationPages, histories, accepted) {
  await left.setViewportSize({ width: 1280, height: 800 })
  await click(left, /八号.*第二次申请.*等待验证/)
  const open = async screenshot => {
    await click(left, '前往验证')
    const dialog = left.getByRole('dialog', { name: '通过好友验证' })
    const input = dialog.getByRole('textbox', { name: '备注名' })
    await visible(input)
    assert.equal(await input.inputValue(), '八号')
    assert(await input.evaluate(el => el === document.activeElement))
    if (screenshot) await shot(left, screenshot)
    assert(await dialog.evaluate(el => el.matches(':modal') && el.scrollWidth <= el.clientWidth &&
      el.offsetWidth === 361 && el.offsetHeight === 170 && el.getBoundingClientRect().right <= innerWidth))
    return input
  }
  const field = await open('approval')
  await field.fill('临时')
  await click(left, '取消')
  await open()
  await field.press('Escape')
  await field.waitFor({ state: 'hidden' })
  assert.equal(approvals.length, 0)
  assert.equal(await left.getByLabel('10 条待处理好友申请').count(), 2)
  step(41)

  await left.setViewportSize({ width: 390, height: 844 })
  await open('mobile-approval')
  await field.fill('模拟验证失败')
  await click(left, '确认')
  await visible(left.getByText('验证失败，请重试'))
  assert.equal(await field.inputValue(), '模拟验证失败')
  assert.equal(await left.getByLabel('10 条待处理好友申请').count(), 2)
  assert.equal(accepted.length, 0)
  await visible(right.getByLabel('1 条待处理好友申请', { exact: true }))
  await visible(right.getByText('好友申请已发送'))
  verifyRoutes()
  await field.fill('　球友 ')
  await field.press('Enter')
  await verifyProfile(left, '球友', '八号', 'demoeight', '女')
  assert.equal(await button(left, '前往验证').count(), 0)
  step(42)

  await click(left, '返回联系人列表')
  await visible(button(left, /球友.*已添加/))
  assert.equal(await left.getByLabel('9 条待处理好友申请').count(), 2)
  await click(left, '联系人分组')
  assert.equal(await left.locator('.contact').count(), 2)
  assert.equal(await button(left, /球友.*@demoeight/).count(), 1)
  assert.equal(await left.getByText('私人备注').count(), 0)
  const initial = ['第二次申请', 'We are friends now!']
  const { thread_id, chat_datas } = approvals[1]
  assert(Number.isSafeInteger(thread_id) && thread_id > 0)
  assert(chat_datas[0].msg_id > 0 && chat_datas[1].msg_id > chat_datas[0].msg_id)
  assert.deepEqual(approvals, [{ error: 1014 }, {
    error: 0, uid: 8, name: '八号', sex: 2, lightchat_id: 'demoeight', icon: '', remark: '球友',
    thread_id, chat_datas: initial.map((msg_content, i) => ({
      thread_id, sender: i ? 10 : 8, msg_content, unique_id: '', status: 2,
      msg_id: chat_datas[i].msg_id, chat_time: chat_datas[i].chat_time,
    })),
  }])
  step(43)

  // 保持窄屏列表，避免桌面端自动展示第一个会话影响未读检查。
  await click(left, '会话')
  const unread = (page, name) => button(page, name).getByLabel('1 条未读', { exact: true })
  await visible(unread(left, /球友/))
  await visible(button(left, /球友/).getByText(initial[1], { exact: true }))
  assert.equal(await left.locator('.thread').count(), 2)
  assert.deepEqual(histories.get(thread_id), chat_datas.map(row => ({ ...row, unique_id: 0 })))
  await verifyTotal(left, 1)
  await visible(left.getByLabel('9 条待处理好友申请'))
  const centers = await left.locator('.sidebar nav button').evaluateAll(buttons => buttons.map(button => {
    const icon = button.getBoundingClientRect()
    const badge = button.querySelector('span').getBoundingClientRect()
    return [badge.x + badge.width / 2 - icon.x, badge.y + badge.height / 2 - icon.y]
  }))
  assert.deepEqual(centers[0], centers[1])
  await shot(left, 'mobile-accepted')
  step(44)

  // 八号仍停留在最后一次申请的搜索结果中。1015 应更新资料、未读和反向申请。
  await visible(right.getByText('你们已经是好友'))
  assert.equal(await right.getByLabel('搜索会话').inputValue(), 'demoten')
  assert.deepEqual(accepted, [{
    error: 0, fromuid: 10, touid: 8, name: 'Ten', sex: 0, lightchat_id: 'demoten',
    icon: '', remark: '私人备注', thread_id, chat_datas,
  }])
  await verifyTotal(right, 1)
  await click(right, '清空搜索')
  await visible(unread(right, /私人备注/))
  await visible(button(right, /私人备注/).getByText(initial[1], { exact: true }))
  await visible(right.getByRole('region', { name: '与乙的对话' }))
  assert.equal(await right.locator('.thread').count(), 2)
  assert.equal(await right.locator('.apply-count').count(), 0)
  await shot(right, 'approved-online')
  step(45)
  await click(right, '联系人')
  await click(right, '新的朋友')
  await click(right, /私人备注.*反向申请.*已添加/)
  await verifyProfile(right, '私人备注', 'Ten', 'demoten', '未知')
  assert.equal(await right.getByText('球友').count(), 0)
  assert.equal(await right.locator('.apply-count').count(), 0)
  assert.equal(await right.locator('.application').count(), 1)
  assert.equal(accepted.length, 1)
  step(46)

  await left.setViewportSize({ width: 1280, height: 800 })
  await left.reload()
  await login(left, 'ten', input.ten)
  await visible(unread(left, /球友/))
  await click(left, '联系人')
  await click(left, '新的朋友')
  await click(left, /球友.*第二次申请.*已添加/)
  await verifyProfile(left, '球友', '八号', 'demoeight', '女')
  assert.equal(await left.getByLabel('9 条待处理好友申请').count(), 2)
  assert.equal(await left.getByText('私人备注').count(), 0)
  await verifyTotal(left, 1)
  assert.deepEqual(applicationPages.at(-1), [1, '第二次申请'])
  step(47)

  await right.reload()
  await login(right, 'eight', input.eight)
  await visible(unread(right, /私人备注/))
  await click(right, '联系人')
  await click(right, '新的朋友')
  await visible(button(right, /私人备注.*反向申请.*已添加/))
  assert.equal(await right.locator('.apply-count').count(), 0)
  await click(right, '联系人分组')
  await click(right, /私人备注.*@demoten/)
  await verifyProfile(right, '私人备注', 'Ten', 'demoten', '未知')
  assert.equal(await right.getByText('球友').count(), 0)
  step(48)

  for (const [page, name, sent] of [[left, '球友', 1], [right, '私人备注', 0]]) {
    await click(page, '发消息')
    await visible(page.getByRole('region', { name: '与' + name + '的对话' }))
    const log = page.getByRole('log')
    await visible(log.getByText(initial[1], { exact: true }))
    await page.locator('.unread').waitFor({ state: 'detached' })
    assert.deepEqual(await log.locator('p').allTextContents(), initial)
    assert.deepEqual(await log.locator('.mine p').allTextContents(), [initial[sent]])
    assert.equal(await page.locator('.thread').count(), 2)
    assert.equal(await page.getByRole('alert').count(), 0)
  }
  await shot(left, 'accepted')
  step(49)
}

async function verifyDelete(left, right, deletions) {
  const contact = /旧备注.*@00000008/
  const unread = left.getByLabel('1 条未读', { exact: true })
  const dialog = left.getByRole('dialog', { name: '删除联系人' })
  async function ask(name) {
    await click(left, '更多操作')
    await click(left, '删除联系人')
    await visible(dialog)
    assert(await dialog.evaluate(el => el.matches(':modal') && el.scrollWidth <= el.clientWidth))
    assert.equal(await dialog.locator('#delete-message').textContent(),
      '将联系人“' + name + '”删除，同时隐藏与该联系人的私聊入口。')
    assert(await button(left, '取消').evaluate(el => document.activeElement === el))
  }
  await visible(unread)
  await home(right, '十一号', '老同学')
  await visible(right.getByRole('log').getByText('旧消息乙', { exact: true }))
  await visible(button(left, /甲/).getByText('暂无消息', { exact: true }))
  await visible(button(left, /旧备注/).getByText('旧消息乙', { exact: true }))
  assert.match(await button(left, /旧备注/).locator('time').innerText(), /^\d\d:\d\d$/)
  assert.deepEqual(leftReads, [[1029, 9]])
  await verifyTotal(left, 1)
  await shot(left, 'preview')
  step(104)
  verifyRoutes()
  await click(left, '联系人')
  await click(left, '联系人分组')
  await click(left, contact)
  await verifyProfile(left, '旧备注', '十一号', '00000008', '未知')
  await ask('旧备注')
  await shot(left, 'delete')
  await left.keyboard.press('Enter')
  await dialog.waitFor({ state: 'hidden' })
  await ask('旧备注')
  await left.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  await click(left, '会话')
  await visible(unread)
  await click(left, '联系人')
  await click(left, contact)
  await verifyProfile(left, '旧备注', '十一号', '00000008', '未知')
  assert.deepEqual(deletions, [])
  step(56)

  await ask('旧备注')
  await click(left, '确定')
  await visible(dialog.getByText('删除联系人失败，请稍后重试'))
  assert.deepEqual(deletions, [{ error: 1014, uid: 7, friend_id: 11 }])
  await click(left, '取消')
  await click(left, '会话')
  await visible(unread)
  await click(left, '联系人')
  await click(left, contact)
  await verifyTotal(left, 1)
  const remark = await openRemark(left, '旧备注')
  await remark.fill('同事')
  await remark.press('Enter')
  await verifyProfile(left, '同事', '十一号', '00000008', '未知')
  step(57)

  await left.setViewportSize({ width: 390, height: 844 })
  await ask('同事')
  await shot(left, 'mobile-delete')
  await click(left, '确定')
  await visible(left.getByText('已删除联系人', { exact: true }))
  await verifyTotal(left, 0)
  assert.equal(deletions.length, 2)
  assert.deepEqual(deletions[1], { error: 0, uid: 7, friend_id: 11 })
  assert.equal(await left.locator('.contact').count(), 2)
  assert.equal(await button(left, /同事/).count(), 0)
  await click(left, '联系人分组')
  await click(left, '会话')
  assert.equal(await left.locator('.thread').count(), 1)
  assert.equal(await left.locator('.unread').count(), 0)
  await left.setViewportSize({ width: 1280, height: 800 })
  step(58)

  await click(right, '联系人')
  await click(right, '联系人分组')
  await visible(button(right, /老同学.*@demoseven/))
  await visible(button(right, '重新添加到通讯录'))
  assert.equal(await button(right, '更多操作').count(), 0)
  await click(right, '会话')
  await visible(right.getByText('好友关系已失效，无法发送消息'))
  await right.getByLabel('消息草稿').fill('仅草稿')
  assert(await button(right, '发送消息').isDisabled())
  assert.deepEqual(await right.getByRole('log').locator('p').allTextContents(), ['旧消息甲', '旧消息乙'])
  await click(right, '账号设置')
  await click(right, '退出登录')
  await visible(button(right, '登录'))
  for (let i = 0; i < 80 && sockets.size > 1; i++) await delay(50)
  step(59)
}

async function verifyReadd(left, right, requests, approvals, accepted) {
  // 七号已从查找结果申请过。十一号单方面保留七号，仍可查看两条旧消息。
  await click(right, '账号设置')
  await click(right, '退出登录')
  await visible(button(right, '登录'))
  for (let i = 0; i < 80 && sockets.size > 1; i++) await delay(50)
  await login(right, 'eleven', input.eleven)
  const old = ['旧消息甲', '旧消息乙']
  const draft = right.getByLabel('消息草稿')
  const log = page => page.getByRole('log')
  const inactive = right.getByText('好友关系已失效，无法发送消息')
  await visible(inactive)
  await visible(log(right).getByText(old[1], { exact: true }))
  assert.deepEqual(await log(right).locator('p').allTextContents(), old)
  await draft.fill('保留草稿')
  assert(await button(right, '发送消息').isDisabled())
  await click(right, '联系人')
  await click(right, '新的朋友')
  await visible(button(right, /七号.*你好 🌙.*等待验证/))
  await click(right, '联系人分组')
  await click(right, /老同学.*@demoseven/)
  await visible(inactive)
  verifyRoutes()
  step(51)

  const readd = button(right, '重新添加到通讯录')
  await visible(readd)
  assert(await readd.evaluate(el => el.offsetWidth === 220 && el.offsetHeight === 40))
  assert.equal(await button(right, /发消息|视频聊天|语音聊天|更多操作/).count(), 0)
  assert.equal(await right.getByRole('dialog').count(), 0)
  await shot(right, 'readd')
  await readd.click()
  const form = await application(right, '十一号', '七号')
  await form.remark.fill('取消的备注')
  await click(right, '取消')
  await form.dialog.waitFor({ state: 'hidden' })
  assert.equal(requests.length, 2)
  step(52)

  await right.setViewportSize({ width: 390, height: 844 })
  await readd.click()
  await application(right, '十一号', '七号')
  await shot(right, 'mobile-readd')
  await form.message.fill('模拟写入失败')
  await form.remark.fill('搭档')
  await click(right, '确认')
  await visible(form.dialog.getByText('申请发送失败，请重试'))
  assert.equal(await form.message.inputValue(), '模拟写入失败')
  assert.equal(await form.remark.inputValue(), '搭档')
  assert.equal(requests.length, 2)
  await form.message.fill('再联系')
  await form.message.press('Enter')
  await visible(right.getByText('好友申请已发送'))
  await visible(right.getByRole('heading', { name: '老同学' }))
  await visible(inactive)
  await visible(button(left, /十一号.*再联系.*等待验证/))
  assert.equal(await left.getByText('搭档').count(), 0)
  assert.deepEqual(requests.slice(2), [{
    error: 0, applyuid: 11, name: '十一号', desc: '再联系', lightchat_id: '00000008', sex: 0, icon: '',
  }])
  await click(right, '重新检查')
  await visible(inactive)
  await visible(right.getByText('好友申请已发送'))
  assert.equal(await button(right, '发消息').count(), 0)
  step(53)

  await click(left, /十一号.*再联系.*等待验证/)
  await click(left, '前往验证')
  await left.getByRole('textbox', { name: '备注名' }).fill('同事')
  await click(left, '确认')
  await verifyProfile(left, '同事', '十一号', '00000008', '未知')
  await verifyProfile(right, '搭档', '七号', 'demoseven', '男')
  assert.equal(await readd.count(), 0)
  assert.equal(await right.locator('.apply-count').count(), 0)
  assert.equal(await left.locator('.apply-count').count(), 0)
  assert.equal(approvals.length, 3)
  assert.equal(accepted.length, 2)
  for (const [body, name, read] of [[approvals.at(-1), '同事', 1], [accepted.at(-1), '搭档', 2]]) {
    assert.equal(body.thread_id, 12)
    assert.equal(body.last_read_message_id, read)
    assert.equal(body.remark, name)
  }
  assert.deepEqual(approvals.at(-1).chat_datas, accepted.at(-1).chat_datas)
  verifyRoutes()
  step(54)

  await click(right, '返回联系人列表')
  await visible(button(right, /搭档.*你好 🌙.*已添加/))
  assert.equal(await right.locator('.contact').count(), 1)
  const history = [...old, '再联系', 'We are friends now!']
  for (const [page, name, count, unread] of [[left, /同事/, 3, 2], [right, /搭档/, 1, 1]]) {
    await click(page, '会话')
    await visible(button(page, name).getByLabel(unread + ' 条未读', { exact: true }))
    await verifyTotal(page, unread)
    assert.equal(await page.locator('.thread').count(), count)
    await click(page, name)
    await visible(log(page).getByText(old[0], { exact: true }))
    await page.locator('.unread').waitFor({ state: 'detached' })
    assert.deepEqual(await log(page).locator('p').allTextContents(), history)
  }
  assert.equal(await draft.inputValue(), '保留草稿')
  await click(right, '发送消息')
  await visible(log(left).getByText('保留草稿', { exact: true }))
  await send(left, '收到回复')
  await visible(log(right).getByText('收到回复', { exact: true }))
  for (const page of [left, right]) {
    await page.locator('.unread').waitFor({ state: 'detached' })
    assert.deepEqual(await log(page).locator('p').allTextContents(), [...history, '保留草稿', '收到回复'])
  }
  step(55)
}

async function verifyOwnProfile(left, right, profiles) {
  const page = left.getByRole('region', { name: '个人信息' })
  const name = left.getByRole('textbox', { name: '名字' })
  const sex = left.getByRole('combobox', { name: '性别' })
  const dialog = left.getByRole('dialog')
  const updated = '晨光 🌙'
  const open = async () => {
    await click(left, '账号设置')
    await click(left, '个人信息')
    await visible(page)
    assert(await page.evaluate(el => el.scrollWidth <= el.clientWidth))
  }
  const values = async () => page.locator('.info-row bdi').allTextContents()
  await left.getByLabel('消息草稿').fill('仍在这里')
  await open()
  assert.deepEqual(await values(), ['七号', 'demoseven', '男'])
  assert.deepEqual(await page.locator('.info-row').evaluateAll(rows => rows.map(row => row.offsetHeight)),
    [82, 56, 56, 56])
  assert(await page.locator('.avatar').evaluate(el => el.offsetWidth === 58 && el.offsetHeight === 58))
  await shot(left, 'profile')
  await click(page, /名字/)
  assert.equal(await name.inputValue(), '七号')
  assert(await name.evaluate(el => el === document.activeElement))
  await name.fill('取消的名字')
  await name.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  await click(page, /性别/)
  assert.equal(await sex.inputValue(), '1')
  await sex.selectOption('0')
  await click(dialog, '取消')
  assert.deepEqual(await values(), ['七号', 'demoseven', '男'])
  assert.deepEqual(profiles, [])
  step(61)

  await click(page, /名字/)
  assert.equal(await name.inputValue(), '七号')
  for (const [value, reason] of [['　', '名字不能为空'], ['a'.repeat(33), '32 个字符'],
    ['好'.repeat(21) + 'ab', '64 个 UTF-8 字节']]) {
    await name.fill(value)
    await click(dialog, '确定')
    await visible(dialog.getByText(reason))
  }
  await name.fill('模拟资料失败')
  await click(dialog, '确定')
  await visible(dialog.getByText('资料保存失败，请重试'))
  assert.equal(await name.inputValue(), '模拟资料失败')
  assert.deepEqual(await values(), ['七号', 'demoseven', '男'])
  assert.deepEqual(profiles, [{ error: 1014 }])
  step(62)

  await name.fill('　' + updated + '  ')
  await name.press('Enter')
  await dialog.waitFor({ state: 'hidden' })
  assert.deepEqual(await values(), [updated, 'demoseven', '男'])
  await click(left, '账号设置')
  await visible(left.locator('.popup-content').getByText(updated, { exact: true }))
  await left.keyboard.press('Escape')
  step(63)

  await left.setViewportSize({ width: 390, height: 844 })
  for (const value of ['0', '2']) {
    await click(page, /性别/)
    await sex.selectOption(value)
    assert(await dialog.evaluate(el => el.matches(':modal') && el.scrollWidth <= el.clientWidth))
    await click(dialog, '确定')
    await dialog.waitFor({ state: 'hidden' })
    assert.deepEqual(await values(), [updated, 'demoseven', value === '0' ? '未知' : '女'])
  }
  assert.deepEqual(profiles.slice(1), [1, 0, 2].map(sex => ({
    error: 0, uid: 7, name: updated, sex, lightchat_id: 'demoseven', icon: '', desc: '',
    lightchat_id_updated_at: '', lightchat_id_next_update_date: '',
  })))
  await shot(left, 'mobile-profile')
  await click(left, '返回列表')
  await click(left, /同事/)
  assert.equal(await left.getByLabel('消息草稿').inputValue(), '仍在这里')
  await visible(left.locator('.mine .sender').getByText(updated, { exact: true }).first())
  step(64)

  await click(right, '返回会话列表')
  await click(right, '联系人')
  await click(right, /搭档.*@demoseven/)
  await verifyProfile(right, '搭档', updated, 'demoseven', '女')
  verifyRoutes()
  step(65)

  await left.setViewportSize({ width: 1280, height: 800 })
  await left.reload()
  for (let i = 0; i < 80 && sockets.size > 1; i++) await delay(50)
  await login(left, 'seven', input.seven)
  await visible(button(left, /同事/))
  await open()
  assert.deepEqual(await values(), [updated, 'demoseven', '女'])
  assert.equal(profiles.length, 4)
  verifyRoutes()
  step(66)
  await verifyHandle(left, right, profiles, open)
}

async function verifyHandle(left, right, profiles, open) {
  const page = left.getByRole('region', { name: '个人信息' })
  const dialog = left.getByRole('dialog', { name: 'LightChat ID' })
  const handle = dialog.getByRole('textbox', { name: 'LightChat ID' })
  const edit = () => click(page, /^LightChat ID/)
  const close = () => dialog.waitFor({ state: 'hidden' })
  const verifyLocked = async date => {
    await edit()
    await visible(dialog.getByText('下次可修改日期：' + date))
    assert.equal(await handle.inputValue(), 'newid007')
    assert(await handle.evaluate(el => el.readOnly))
    assert(await button(dialog, '确定').isDisabled())
    assert(await dialog.evaluate(el => el.matches(':modal') && el.scrollWidth <= el.clientWidth))
  }

  await edit()
  assert.equal(await handle.inputValue(), 'demoseven')
  await handle.fill('newid007')
  await click(dialog, '取消')
  await edit()
  assert.equal(await handle.inputValue(), 'demoseven')
  for (const value of ['1234567', '1234567890123', 'abc_1234']) {
    await handle.fill(value)
    await click(dialog, '确定')
    await visible(dialog.getByText('长度为 8-12'))
  }
  assert.equal(profiles.length, 4)
  await handle.fill('DemoSeven')
  await handle.press('Enter')
  await close()
  assert.deepEqual(profiles[4], profiles[3])
  step(67)

  await edit()
  await handle.fill('demoeight')
  await click(dialog, '确定')
  await visible(dialog.getByText('LightChat ID 已被占用'))
  assert.equal(await handle.inputValue(), 'demoeight')
  assert.deepEqual(profiles[5], { error: 1016 })
  await shot(left, 'change-id')
  await handle.fill(' NewID007　')
  await handle.press('Enter')
  await close()
  const { lightchat_id_updated_at: today, lightchat_id_next_update_date: next } = profiles[6]
  assert.equal(Date.parse(next) - Date.parse(today), 365 * 86400000)
  assert.deepEqual(profiles[6], { ...profiles[3], lightchat_id: 'newid007',
    lightchat_id_updated_at: today, lightchat_id_next_update_date: next })
  assert.deepEqual(await page.locator('.info-row bdi').allTextContents(), ['晨光 🌙', 'newid007', '女'])
  await left.setViewportSize({ width: 390, height: 844 })
  await verifyLocked(next)
  await shot(left, 'mobile-change-id')
  await click(dialog, '取消')
  step(68)

  await click(right, '返回联系人列表')
  await click(right, /搭档.*@demoseven/)
  await verifyProfile(right, '搭档', '晨光 🌙', 'newid007', '女')
  await click(right, '返回联系人列表')
  await visible(button(right, /搭档.*@newid007/))
  const search = right.getByLabel('搜索联系人')
  await search.fill('demoseven')
  await search.press('Enter')
  await visible(right.getByText('无法找到该用户'))
  await search.fill('newid007')
  await search.press('Enter')
  await visible(right.getByRole('region', { name: '与搭档的对话' }))
  const history = ['旧消息甲', '旧消息乙', '再联系', 'We are friends now!', '保留草稿', '收到回复']
  assert.deepEqual(await right.getByRole('log').locator('p').allTextContents(), history)
  verifyRoutes()
  step(69)

  await left.setViewportSize({ width: 1280, height: 800 })
  await left.reload()
  for (let i = 0; i < 80 && sockets.size > 1; i++) await delay(50)
  await login(left, 'seven', input.seven)
  await click(left, /同事/)
  await visible(left.getByRole('log').getByText(history[0], { exact: true }))
  assert.deepEqual(await left.getByRole('log').locator('p').allTextContents(), history)
  await open()
  await verifyLocked(next)
  await click(dialog, '取消')
  assert.equal(profiles.length, 7)
  verifyRoutes()
  step(70)
}

async function verifyEmailCode(left, right) {
  const sent = '验证码已发送到邮箱，请注意查收'
  const address = 'sample@example.invalid'
  const email = page => page.getByLabel('邮箱', { exact: true })
  const code = page => page.getByLabel('验证码', { exact: true })
  const replies = []
  left.on('response', response => {
    if (new URL(response.url()).pathname === '/get_varifycode') replies.push(response)
  })
  await click(left, '注册')
  await visible(left.getByRole('heading', { name: '注册' }))
  await email(left).fill('bad')
  await click(left, '获取')
  await visible(left.getByText('邮箱地址不正确'))
  assert.equal(replies.length, 0)
  await email(left).fill(' ' + address + ' ')
  const start = Date.now()
  await click(left, '获取')
  await visible(left.getByText(sent))
  assert(await button(left, /^([1-9]|10)$/).isDisabled())
  assert.equal(await code(left).inputValue(), '')
  assert.deepEqual(await replies[0].json(), { error: 0, email: address })
  await shot(left, 'email-code')
  step(71)

  await right.setViewportSize({ width: 390, height: 844 })
  await click(right, '忘记密码')
  await email(right).fill('bounce@example.invalid')
  await click(right, '获取')
  await visible(right.getByText('验证码获取失败，请稍后重试'))
  await click(right, '返回登录')
  await click(right, '忘记密码')
  await email(right).fill('reset@example.invalid')
  await email(right).press('Enter')
  await visible(right.getByText(sent))
  assert.equal(await code(right).inputValue(), '')
  assert(await right.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await shot(right, 'mobile-email-code')
  await click(right, '返回登录')
  await right.setViewportSize({ width: 1280, height: 800 })
  step(72)

  await button(left, '获取').waitFor({ state: 'visible', timeout: 14000 })
  assert(Date.now() - start >= 9900)
  await click(left, '获取')
  await visible(left.getByText(sent))
  assert.equal(replies.length, 2)
  assert.deepEqual(await replies[1].json(), { error: 0, email: address })
  await code(left).fill('0000')
  await email(left).fill('other@example.invalid')
  assert.equal(await code(left).inputValue(), '')
  await click(left, '返回登录')
  assert.equal(await email(left).inputValue(), '')
  assert.equal(await left.getByLabel('密码', { exact: true }).inputValue(), '')
  step(73)
}

// 只从隔离收件箱的私有管道收码。每封邮件消费四个字节，重发也算一封。
function readMailCode() {
  const bytes = Buffer.alloc(4)
  for (let offset = 0; offset < bytes.length;) {
    const count = readSync(input.mailFd, bytes, offset, bytes.length - offset)
    assert(count > 0)
    offset += count
  }
  const code = bytes.toString('ascii')
  assert(/^[0-9a-f]{4}$/.test(code))
  return code
}

async function verifyAvatarDownloads(left, right, profiles) {
  const downloads = []
  const observe = (request, response) => {
    if (!request.url.startsWith('/media/get?')) return
    response.once('finish', () => downloads.push([request.url, response.statusCode]))
  }
  server.httpServer.prependListener('request', observe)
  const upload = async color => {
    const png = await left.evaluate(value => {
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 300
      const ctx = canvas.getContext('2d')
      ctx.fillStyle = value
      ctx.fillRect(0, 0, 300, 300)
      return canvas.toDataURL().split(',')[1]
    }, color)
    await click(left, '头像')
    await left.getByLabel('选择图片').setInputFiles({
      name: 'color.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64'),
    })
    await visible(left.getByRole('group', { name: '移动或缩放选区' }))
    await click(left, '确定')
    await left.getByRole('dialog').waitFor({ state: 'hidden' })
    const saved = profiles.at(-1)
    assert.equal(saved.uid, 7)
    assert.match(saved.icon, /^media:\/\/avatar\/avatar_[0-9a-f]{32}$/)
    return '/media/get?file_id=' + saved.icon.split('/').at(-1)
  }
  const colorOf = async (page, selector, color) => {
    await page.waitForFunction(({ selector, color }) => {
      const images = [...document.querySelectorAll(selector)]
      if (!images.length || !images[0].src.startsWith('blob:')) return false
      const ctx = document.createElement('canvas').getContext('2d')
      return images.every(image => {
        if (image.src !== images[0].src || !image.naturalWidth) return false
        ctx.drawImage(image, 0, 0, 1, 1)
        return ctx.getImageData(0, 0, 1, 1).data[color] > 245
      })
    }, { selector, color })
  }
  const chat = '.message:not(.mine) .avatar'
  const details = '.identity .avatar'
  const fallback = await right.locator(chat).first().getAttribute('src')
  const red = await upload('#ff0000')
  await click(right, '返回会话列表')
  await click(right, '联系人')
  await click(right, /搭档.*@newid007/)
  await verifyProfile(right, '搭档', '晨光 🌙', 'newid007', '女')
  await colorOf(right, details + ', .contact .avatar', 0)
  await shot(right, 'mobile-portrait')
  await click(right, '发消息')
  await right.setViewportSize({ width: 1280, height: 800 })
  await visible(right.getByRole('log').getByText('收到回复', { exact: true }))
  assert(await right.locator(chat).count() > 1)
  await colorOf(right, '.thread .avatar, ' + chat, 0)
  assert.deepEqual(downloads, [[red, 200]])
  step(85)

  await right.reload()
  for (let i = 0; i < 80 && sockets.size > 1; i++) await delay(50)
  await login(right, 'eleven', input.eleven)
  await visible(right.getByRole('log').getByText('收到回复', { exact: true }))
  await colorOf(right, '.thread .avatar, ' + chat, 0)
  assert.deepEqual(downloads, [[red, 200], [red, 304]])
  verifyRoutes()
  step(86)

  const blue = await upload('#0000ff')
  assert.notEqual(red, blue)
  await colorOf(right, chat, 0)
  const missing = route => route.fulfill({ status: 404, json: { error: 404 } })
  const target = new URL(blue, input.origin).href
  await right.route(target, missing)
  const failed = right.waitForResponse(response => response.url() === target && response.status() === 404)
  await click(right, '联系人')
  await click(right, '联系人分组')
  await verifyProfile(right, '搭档', '晨光 🌙', 'newid007', '女')
  await failed
  assert.equal(await right.locator(details).getAttribute('src'), fallback)
  await right.unroute(target, missing)
  await click(right, '发消息')
  await visible(right.getByRole('log').getByText('收到回复', { exact: true }))
  await colorOf(right, '.thread .avatar, ' + chat, 2)
  assert.deepEqual(downloads.slice(2), [[blue, 200]])
  await shot(right, 'portrait')
  step(87)

  await left.reload()
  for (let i = 0; i < 80 && sockets.size > 1; i++) await delay(50)
  await login(left, 'seven', input.seven)
  await click(left, /同事/)
  await visible(left.getByRole('log').getByText('收到回复', { exact: true }))
  await colorOf(left, '.sidebar .avatar, .mine .avatar', 2)
  await click(left, '账号设置')
  await click(left, '个人信息')
  await click(left, '头像')
  await colorOf(left, '.sidebar .avatar, .portrait-row .avatar, dialog .avatar', 2)
  await click(left, '取消')
  assert.deepEqual(downloads.slice(2), [[blue, 200], [blue, 200]])
  server.httpServer.removeListener('request', observe)
  verifyRoutes()
  step(88)
}

async function verifyAttachments(page, other) {
  const search = page.getByLabel('搜索会话')
  await search.fill('同事')
  await click(page, /同事/)
  const draft = page.getByLabel('消息草稿')
  const list = page.getByRole('list', { name: '附件预览' })
  const count = () => list.getByRole('listitem').count()
  const choose = async files => {
    const picker = page.waitForEvent('filechooser')
    await click(page, '添加附件')
    const chooser = await picker
    assert(chooser.isMultiple())
    await chooser.setFiles(files)
  }
  const requests = []
  function observe(request) {
    if (new URL(request.url()).pathname.startsWith('/file/')) requests.push(request.method())
  }
  page.on('request', observe)
  const text = '先看这两张图，记录在文件里。'
  await visible(page.getByRole('log').getByText('收到回复', { exact: true }))
  const before = await page.getByRole('log').locator('p').allTextContents()
  await draft.fill(text)
  await draft.evaluate(el => el.setSelectionRange(1, 3))
  const images = await page.evaluate(() => [[300, 150], [100, 200]].map(([w, h], index) => {
    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = index ? '#254c60' : '#bce1e6'
    ctx.fillRect(0, 0, w, h)
    ctx.fillStyle = index ? '#f1ce90' : '#fff5bb'
    ctx.beginPath()
    ctx.arc(w * 0.64, h * 0.3, w * 0.11, 0, 2 * Math.PI)
    ctx.fill()
    ctx.fillStyle = index ? '#699b8d' : '#4a8989'
    ctx.beginPath()
    ctx.moveTo(0, h)
    ctx.lineTo(w * 0.27, h * 0.31)
    ctx.lineTo(w, h * 0.78)
    ctx.lineTo(w, h)
    ctx.fill()
    ctx.fillStyle = index ? '#c4d9b4' : '#69b6bf'
    ctx.fillRect(0, h * 0.72, w, h)
    return canvas.toDataURL(index ? 'image/jpeg' : 'image/png').split(',')[1]
  }))
  const note = { name: '记录.txt', mimeType: 'text/plain', buffer: Buffer.alloc(1536, 65) }
  await choose([
    { name: '湖面.PNG', mimeType: 'image/png', buffer: Buffer.from(images[0], 'base64') }, note,
    { name: '封面.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(images[1], 'base64') },
  ])
  await visible(list)
  assert.deepEqual(await list.getByRole('button', { name: /^移除附件/ }).evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-label'))),
    ['移除附件 湖面.PNG', '移除附件 记录.txt', '移除附件 封面.jpg'])
  const sizes = () => list.locator('img').evaluateAll(nodes => Promise.all(nodes.map(async img => {
    await img.decode()
    return [img.width, img.height]
  })))
  await visible(list.getByAltText('封面.jpg'))
  assert.deepEqual(await sizes(), [[120, 60], [40, 80]])
  await visible(list.getByText('1.50 KB'))
  assert(await draft.evaluate(el => document.activeElement === el && el.selectionStart === 1 && el.selectionEnd === 3))
  await choose([])
  assert.equal(await count(), 3)
  assert.equal(await draft.inputValue(), text)
  assert(await button(page, '发送消息').isEnabled())
  assert.equal(await draft.inputValue(), text)
  await shot(page, 'attachments')
  step(89)

  await page.setViewportSize({ width: 390, height: 844 })
  await shot(page, 'mobile-attachments')
  await click(page, '返回会话列表')
  await search.fill('')
  await click(page, /同桌 🌙/)
  assert.equal(await list.count(), 0)
  assert.equal(await draft.inputValue(), '')
  await click(page, '返回会话列表')
  await click(page, /同事/)
  await visible(list.getByAltText('封面.jpg'))
  assert.deepEqual(await sizes(), [[120, 60], [40, 80]])
  assert.equal(await draft.inputValue(), text)
  await click(list, '移除附件 记录.txt')
  await choose([note])
  assert.equal(await count(), 3)
  step(90)

  await draft.evaluate(input => {
    const dataTransfer = new DataTransfer()
    dataTransfer.setData('text/plain', 'file:///D:/外部地址.txt')
    input.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }))
  })
  assert.equal(await count(), 3)
  assert.equal(await draft.inputValue(), text)
  await draft.evaluate(input => {
    const dataTransfer = new DataTransfer()
    dataTransfer.items.add(new File([], '空.txt'))
    dataTransfer.items.add(new File(['x'], '坏图.png', { type: 'image/png' }))
    dataTransfer.items.add(new File(['sample'], '很长的名称'.repeat(12) + '.csv'))
    for (const type of ['dragover', 'drop']) {
      input.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer }))
    }
  })
  await visible(page.getByText('不能添加空文件'))
  await visible(list.getByText('坏图.png'))
  assert.equal(await count(), 5)
  assert(await list.evaluate(el => el.scrollWidth > el.clientWidth && document.body.scrollWidth <= innerWidth))
  await click(list, /移除附件 很长的名称/)
  await click(list, '移除附件 坏图.png')
  await click(list, '移除附件 封面.jpg')
  await click(list, '移除附件 湖面.PNG')
  await click(list, '移除附件 记录.txt')
  assert.equal(await list.count(), 0)
  assert.equal(await draft.inputValue(), text)
  assert(await button(page, '发送消息').isEnabled())
  assert.deepEqual(await page.getByRole('log').locator('p').allTextContents(), before)
  assert.deepEqual(requests, [])
  page.off('request', observe)
  await page.setViewportSize({ width: 1280, height: 800 })
  verifyRoutes()
  step(91)
  await verifyFileUpload(page, choose, before, text)
  await verifyFileMessages(page, other, choose, text, images[0])
}

// 等真实服务处理完一块，暂扣应答，用户暂停后再放行。
function holdChunk() {
  let arrive, release
  const received = new Promise(resolve => { arrive = resolve })
  const waiting = new Promise(resolve => { release = resolve })
  return {
    release,
    async wait() {
      const timer = setTimeout(() => arrive(false), 10000)
      try {
        assert(await received)
      } finally {
        clearTimeout(timer)
      }
    },
    async hold(route, response) {
      arrive(true)
      await waiting
      await route.fulfill({ response })
    },
  }
}

async function verifyFileUpload(page, choose, before, text) {
  const draft = page.getByLabel('消息草稿')
  const list = page.getByRole('list', { name: '附件预览' })
  const bytes = Buffer.concat([Buffer.alloc(16384, 65), Buffer.alloc(16384, 66), Buffer.from([0, 255, 65])])
  const name = '分块记录.bin'
  const requests = []
  const second = holdChunk()
  const routeUpload = async route => {
    const request = route.request()
    const body = request.postDataJSON()
    if (body.file_name !== name) return route.continue()
    const init = request.url().endsWith('/init')
    const response = await route.fetch()
    const result = await response.json()
    requests.push([body.file_id, init ? 'init' : body.offset, result.offset, result.complete])
    // 首块、末块都实际写入，丢弃应答。重试必须重新取偏移，不能重复写入。
    if (!init && body.offset !== 16384) return route.abort('failed')
    if (!init) return second.hold(route, response)
    await route.fulfill({ response })
  }
  await page.route('**/file/upload/*', routeUpload)
  await choose([{ name, mimeType: 'application/octet-stream', buffer: bytes },
    { name: '小文件.txt', mimeType: 'text/plain', buffer: Buffer.from([120]) }])
  await click(list, '上传 ' + name)
  await visible(list.getByText('上传失败'))
  const id = requests[0][0]
  assert.match(id, /^[0-9a-f-]{36}$/)
  assert.deepEqual(requests, [[id, 'init', 0, false], [id, 0, 16384, false]])
  await click(list, '重试上传 ' + name)
  await visible(list.getByText('49%'))
  assert.equal(await list.getByRole('progressbar').getAttribute('value'), '16384')
  await second.wait()
  await shot(page, 'upload')
  step(92)
  await click(list, '暂停上传 ' + name)
  await visible(list.getByText('已暂停 49%'))
  second.release()
  assert(await button(page, '发送消息').isDisabled())
  await shot(page, 'pause-upload')

  await page.setViewportSize({ width: 390, height: 844 })
  await click(page, '返回会话列表')
  await click(page, /同桌 🌙/)
  assert.equal(await list.count(), 0)
  await click(page, '返回会话列表')
  await click(page, /同事/)
  await visible(list.getByText('已暂停 49%'))
  await click(list, '上传 小文件.txt')
  await visible(list.getByText('已上传，未发送'))
  await shot(page, 'mobile-upload')
  assert.equal(requests.length, 4)
  assert.equal(await list.getByRole('progressbar').getAttribute('value'), '16384')
  await click(list, '继续上传 ' + name)
  await visible(list.getByText('上传失败'))
  assert.deepEqual(requests.slice(2), [
    [id, 'init', 16384, false], [id, 16384, 32768, false],
    [id, 'init', 32768, false], [id, 32768, bytes.length, true],
  ])
  step(102)
  step(93)
  await click(list, '重试上传 ' + name)
  await visible(list.getByText('已上传，未发送').nth(1))
  assert.deepEqual(requests.slice(6), [[id, 'init', bytes.length, true]])
  assert(await button(page, '发送消息').isEnabled())
  assert.equal(await draft.inputValue(), text)
  await click(list, '移除附件 小文件.txt')
  assert(await button(page, '发送消息').isEnabled())
  assert.deepEqual(await page.getByRole('log').locator('p').allTextContents(), before)
  await page.unroute('**/file/upload/*', routeUpload)
  await page.setViewportSize({ width: 1280, height: 800 })
  step(94)
}

async function verifyFileMessages(left, right, choose, text, png) {
  const list = left.getByRole('list', { name: '附件预览' })
  const draft = left.getByLabel('消息草稿')
  const names = ['分块记录.bin', '湖面.PNG']
  const bubble = (page, name) => page.getByRole('group', { name: '文件 ' + name, exact: true })
  const verify = async (page, mine, downloaded = false) => {
    const log = page.getByRole('log')
    await visible(log.getByText(text, { exact: true }))
    for (const name of names) await visible(bubble(page, name))
    const items = log.locator(mine ? '.mine .file-bubble' : '.message:not(.mine) .file-bubble')
    assert.deepEqual(await items.locator('bdi').allTextContents(), names)
    assert.equal(await items.first().locator('small').innerText(), '32.00 KB')
    assert.equal(await log.getByText(/"msg_type"/).count(), 0)
    assert.equal(await log.getByRole('img').count(), 0)
    assert.equal(await log.locator('.file-bubble').count(), 2)
    assert.deepEqual(await items.getByRole('button').allTextContents(),
      mine ? [] : ['下载', downloaded ? '再次下载' : '下载'])
  }
  const uploaded = []
  const observe = request => {
    if (new URL(request.url()).pathname === '/file/upload/init') uploaded.push(request.postDataJSON().file_name)
  }
  left.on('request', observe)
  await choose([{ name: names[1], mimeType: 'image/png', buffer: Buffer.from(png, 'base64') }])
  await visible(list.getByAltText(names[1]))
  await click(left, '发送消息')
  await list.waitFor({ state: 'hidden' })
  assert.equal(await draft.inputValue(), '')
  await verify(left, true)
  await verify(right, false)
  verifyRoutes()
  step(95)

  // 在线推送的图片走普通浏览器下载。用实际下载事件检查建议名和字节。
  await right.evaluate(() => { window.showSaveFilePicker = undefined })
  const received = right.waitForEvent('download')
  await click(bubble(right, names[1]), '下载')
  const download = await received
  assert.equal(download.suggestedFilename(), names[1])
  assert(readFileSync(await download.path()).equals(Buffer.from(png, 'base64')))
  await download.delete()
  await visible(bubble(right, names[1]).getByText('已交给浏览器下载'))
  step(98)

  const retry = left.locator('.message').filter({ has: bubble(left, names[0]) }).getByRole('button', { name: '重试' })
  await retry.waitFor({ state: 'visible', timeout: 22000 })
  await retry.click()
  await left.waitForFunction(() => [...document.querySelectorAll('.mine:has(.file-bubble) .sent')].length === 2)
  await verify(left, true)
  await verify(right, false, true)
  assert.deepEqual(uploaded, [names[1]])
  left.off('request', observe)
  await visible(button(left, /同事.*［文件］湖面.PNG/))
  await shot(left, 'file-messages')
  step(96)

  await Promise.all([left.reload(), right.reload()])
  for (let i = 0; i < 80 && sockets.size; i++) await delay(50)
  await left.setViewportSize({ width: 390, height: 844 })
  const reads = leftReads.length
  await login(left, 'seven', input.seven)
  await visible(button(left, /同事/).getByText('［文件］湖面.PNG', { exact: true }))
  assert.deepEqual(await left.locator('.thread .summary > span').allTextContents(),
    [input.messages.at(-1), '［文件］湖面.PNG', input.firstMessages.at(-1)])
  assert.equal(await left.locator('.thread time').count(), 3)
  assert.deepEqual(await left.locator('.thread .summary > span').evaluateAll(items =>
    items.map(el => el.scrollWidth > el.clientWidth)), [false, false, true])
  assert(await left.evaluate(() => document.body.scrollWidth <= innerWidth))
  await shot(left, 'mobile-preview')
  assert.equal(leftReads.length, reads)
  step(105)
  await click(left, /同事/)
  await left.setViewportSize({ width: 1280, height: 800 })
  await verify(left, true)
  await login(right, 'eleven', input.eleven)
  await verify(right, false)
  await right.setViewportSize({ width: 390, height: 844 })
  await click(right, /搭档/)
  await verify(right, false)
  assert(await right.evaluate(() => document.body.scrollWidth <= innerWidth))
  await shot(right, 'mobile-file-messages')
  await right.setViewportSize({ width: 1280, height: 800 })
  verifyRoutes()
  step(97)
  await verifyDownload(right, bubble(right, names[0]), names[0])
  await verifyListReconnect(left, right)
}

async function verifyListReconnect(left, right) {
  // 十一号最后登录，已缓存文件历史。留在列表时断线，离线期间七号发来新的文字。
  await right.setViewportSize({ width: 390, height: 844 })
  await click(right, '返回会话列表')
  const row = button(right, /搭档/)
  await visible(row.getByText('［文件］湖面.PNG', { exact: true }))
  const reads = rightReads.length
  const receiver = [...sockets.keys()].at(-1)
  receiver.destroy()
  await visible(right.getByText('正在重连…', { exact: true }))
  await right.context().setOffline(true)
  const text = '明天再看'
  await send(left, text)
  await visible(left.locator('.mine').filter({ hasText: text }).locator('.sent'))
  await right.context().setOffline(false)
  await visible(row.getByText(text, { exact: true }))
  await visible(row.getByLabel('1 条未读', { exact: true }))
  assert.equal(rightReads.length, reads)
  await verifyTotal(right, 1)
  await shot(right, 'mobile-preview-reconnect')
  await row.click()
  await visible(right.getByRole('log').getByText(text, { exact: true }))
  await right.locator('.thread .unread').waitFor({ state: 'detached' })
  assert.deepEqual(rightReads.slice(reads), [[1029, 12], [1039, 12]])
  verifyRoutes()
  step(106)
}

async function verifyDownload(page, bubble, name) {
  // 用浏览器私有文件系统替代操作系统选择窗口，实际创建、写入并关闭文件。
  await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory()
    const handle = await root.getFileHandle('test.bin', { create: true })
    const existing = await handle.createWritable()
    await existing.write('old')
    await existing.close()
    window.suggestions = []
    window.showSaveFilePicker = async ({ suggestedName }) => {
      window.suggestions.push(suggestedName)
      if (window.suggestions.length === 1) throw new DOMException('', 'AbortError')
      return handle
    }
    window.savedFile = async () => Array.from(new Uint8Array(await (await handle.getFile()).arrayBuffer()))
  })
  const saved = async () => Buffer.from(await page.evaluate(() => window.savedFile()))
  const fits = () => bubble.evaluate(element => {
    const view = element.closest('.history').getBoundingClientRect()
    const rect = element.getBoundingClientRect()
    return rect.top >= view.top && rect.bottom <= view.bottom
  })
  const offsets = []
  const retry = holdChunk()
  let release
  const waiting = new Promise(resolve => { release = resolve })
  const intercept = async route => {
    const offset = Number(new URL(route.request().url()).searchParams.get('offset'))
    offsets.push(offset)
    if (offsets.length === 3) return retry.hold(route, await route.fetch())
    if (offsets.length !== 2) return route.continue()
    await waiting
    await route.abort('failed')
  }
  await page.route('**/file/download/chunk?*', intercept)
  await click(bubble, '下载')
  await button(bubble, '下载').waitFor()
  assert.deepEqual(offsets, [])
  assert.deepEqual(await page.evaluate(() => window.suggestions), [name])
  // 把未展开的气泡放在输入框上方，展开后进度文字也应能完整看到。
  await bubble.evaluate(element => element.scrollIntoView({ block: 'end' }))
  await click(bubble, '下载')
  await visible(bubble.getByText('下载中 49%'))
  assert.equal(await bubble.getByRole('progressbar').getAttribute('value'), '16384')
  assert(await button(bubble, '暂停下载').isEnabled())
  assert(await fits())
  await shot(page, 'download')
  step(99)

  await page.setViewportSize({ width: 390, height: 844 })
  release()
  await visible(bubble.getByText('下载失败'))
  assert((await saved()).equals(Buffer.from('old')))
  assert(await page.evaluate(() => document.body.scrollWidth <= innerWidth))
  assert(await fits())
  await shot(page, 'mobile-download')
  await click(bubble, '重试下载')
  await retry.wait()
  await click(bubble, '暂停下载')
  retry.release()
  await visible(bubble.getByText('已暂停 49%'))
  await click(page, '返回会话列表')
  await click(page, /搭档/)
  await visible(button(bubble, '继续下载'))
  assert.equal(await bubble.getByRole('progressbar').getAttribute('value'), '16384')
  assert((await saved()).equals(Buffer.from('old')))
  assert.deepEqual(offsets, [0, 16384, 16384])
  assert(await fits())
  await shot(page, 'mobile-pause-download')
  await click(bubble, '继续下载')
  await visible(bubble.getByText('已下载', { exact: true }))
  const expected = Buffer.concat([Buffer.alloc(16384, 65), Buffer.alloc(16384, 66), Buffer.from([0, 255, 65])])
  assert((await saved()).equals(expected))
  assert.deepEqual(offsets, [0, 16384, 16384, 16384, 32768])
  step(103)
  assert.deepEqual(await page.evaluate(() => window.suggestions), [name, name])
  step(100)

  await click(bubble, '再次下载')
  await visible(bubble.getByText('已下载', { exact: true }))
  assert((await saved()).equals(expected))
  assert.deepEqual(offsets.slice(5), [0, 16384, 32768])
  assert.deepEqual(await page.evaluate(() => window.suggestions), [name, name, name])
  await page.unroute('**/file/download/chunk?*', intercept)
  await page.setViewportSize({ width: 1280, height: 800 })
  verifyRoutes()
  step(101)
}

async function verifyHistoryWindow(left, right, pages) {
  const texts = input.history
  const log = page => page.getByRole('log')
  const messages = page => log(page).locator('.message')
  const atEnd = page => page.waitForFunction(() => {
    const el = document.querySelector('.history')
    return el && el.scrollHeight > el.clientHeight && el.scrollHeight - el.clientHeight - el.scrollTop <= 1
  })
  const position = item => item.evaluate(el =>
    el.getBoundingClientRect().top - el.closest('.history').getBoundingClientRect().top)
  async function prepend(page, count) {
    // 在滚动事件交付之前采样原首条，在下一帧核对同一个 DOM 节点的位置。
    const first = await messages(page).first().elementHandle()
    const top = await first.evaluate(el => {
      const area = el.closest('.history')
      area.scrollTop = 0
      return el.getBoundingClientRect().top - area.getBoundingClientRect().top
    })
    await page.waitForFunction(n => document.querySelectorAll('.history .message').length === n, count)
    await page.evaluate(() => new Promise(done => requestAnimationFrame(done)))
    assert(Math.abs(await position(first) - top) <= 1)
    assert(await log(page).evaluate(el => el.scrollTop > 0 && el.scrollWidth <= el.clientWidth))
  }

  for (let i = 0; i < 35; i++) {
    const [from, to] = i % 2 ? [right, left] : [left, right]
    await send(from, texts[i], true)
    await visible(log(to).getByText(texts[i], { exact: true }))
  }
  await right.locator('.thread .unread').waitFor({ state: 'detached' })
  await right.reload()
  const start = pages.length
  await login(right, 'eleven', input.eleven)
  await click(right, /搭档/)
  await visible(log(right).getByText(texts[34], { exact: true }))
  await atEnd(right)
  assert.deepEqual(pages.slice(start).map(page => page.size), [10, 10, 10, 10, 5])
  assert.deepEqual(await log(right).locator('p').allTextContents(), texts.slice(15, 35))
  assert.equal(await messages(right).count(), 20)
  await shot(right, 'mobile-history')
  step(107)

  const before = rightReads.length
  await prepend(right, 40)
  assert.deepEqual(await log(right).locator('.file-bubble bdi').allTextContents(), ['分块记录.bin', '湖面.PNG'])
  assert.deepEqual((await log(right).locator('p').allTextContents()).slice(-35), texts.slice(0, 35))
  await prepend(right, 45)
  await shot(right, 'mobile-earlier')
  await log(right).evaluate(el => { el.scrollTop = 0 })
  await visible(log(right).getByText('旧消息甲', { exact: true }))
  await right.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
  assert.equal(await messages(right).count(), 45)
  assert.equal(rightReads.length, before)
  step(108)

  const original = await messages(right).first().elementHandle()
  const top = await position(original)
  await send(left, texts[35])
  await visible(log(right).getByText(texts[35], { exact: true }))
  assert.equal(await messages(right).count(), 46)
  assert(Math.abs(await position(original) - top) <= 1)
  assert.equal(await right.locator('.thread .unread').textContent(), '1')
  await verifyTotal(right, 1)
  assert.equal(rightReads.length, before)
  await log(right).evaluate(el => { el.scrollTop = el.scrollHeight })
  await right.locator('.thread .unread').waitFor({ state: 'detached' })
  await verifyTotal(right, 0)
  assert.deepEqual(rightReads.slice(before), [[1029, 12], [1039, 12]])
  await send(left, texts[36])
  await visible(log(right).getByText(texts[36], { exact: true }))
  await atEnd(right)
  await right.locator('.thread .unread').waitFor({ state: 'detached' })
  assert.equal(await messages(right).count(), 47)
  step(109)

  await left.getByLabel('消息草稿').fill('留在这段对话里')
  await click(left, /同桌 🌙/)
  await visible(log(left).getByText(input.messages.at(-1), { exact: true }))
  await click(left, /同事/)
  await visible(log(left).getByText(texts[36], { exact: true }))
  await atEnd(left)
  assert.deepEqual(await log(left).locator('p').allTextContents(), texts.slice(-20))
  await prepend(left, 40)
  assert.equal(await left.getByLabel('消息草稿').inputValue(), '留在这段对话里')
  await shot(left, 'earlier')
  verifyRoutes()
  step(110)
}

async function verifyRegistration(page, other) {
  await Promise.all([page.reload(), other.reload()])
  for (let i = 0; i < 80 && sockets.size; i++) await delay(50)
  assert.equal(sockets.size, 0)
  const code = readMailCode()
  assert(readMailCode() === code)
  const replies = []
  page.on('response', response => {
    if (new URL(response.url()).pathname === '/user_register') replies.push(response)
  })
  const entry = label => page.getByLabel(label, { exact: true })
  const email = 'sample@example.invalid'
  await click(page, '注册')
  await entry('邮箱').fill(email)
  await click(page, '确认注册')
  await visible(page.getByText('名字不能为空'))
  await entry('名字').fill('　新朋友 ')
  await page.setViewportSize({ width: 390, height: 844 })
  assert(await page.locator('.login').evaluate(el => el.scrollWidth <= el.clientWidth))
  await shot(page, 'mobile-register')
  await entry('密码').fill(input.signup)
  await click(page, '显示密码')
  assert.equal(await entry('密码').getAttribute('type'), 'text')
  assert.equal(await entry('确认密码').getAttribute('type'), 'password')
  await click(page, '隐藏密码')
  await entry('确认密码').fill(input.signup.slice(1))
  await click(page, '确认注册')
  await visible(page.getByText('两次输入的密码不一致'))
  assert.equal(replies.length, 0)
  await entry('确认密码').fill(input.signup)
  step(74)

  await entry('验证码').fill((code[0] === '0' ? '1' : '0') + code.slice(1))
  await click(page, '确认注册')
  await visible(page.getByText('验证码错误，请重新输入'))
  assert.equal(await entry('验证码').inputValue(), '')
  await entry('名字').fill('模拟注册失败')
  await entry('验证码').fill(code)
  await click(page, '确认注册')
  await visible(page.getByText('注册失败，请稍后重试'))
  assert.deepEqual(await replies[0].json(), { error: 1004 })
  assert.deepEqual(await replies[1].json(), { error: 1012 })
  step(75)

  await page.setViewportSize({ width: 1280, height: 800 })
  await entry('名字').fill('　新朋友 ')
  const start = Date.now()
  await entry('验证码').press('Enter')
  await visible(page.getByRole('heading', { name: '注册成功' }))
  await visible(page.getByText('5 秒后返回登录'))
  assert.equal(replies.length, 3)
  const result = await replies[2].json()
  assert.deepEqual(Object.keys(result).sort(), ['email', 'error', 'icon', 'lightchat_id', 'name', 'uid'])
  assert.equal(result.name, '新朋友')
  assert.match(result.lightchat_id, /^[a-z0-9]{8,12}$/)
  assert.match(result.icon, /^:\/res\/head_[1-5]\.jpg$/)
  await shot(page, 'registered')
  await visible(button(page, '登录'))
  assert(Date.now() - start >= 4900)
  assert.equal(await entry('邮箱').inputValue(), email)
  assert.equal(await entry('密码').inputValue(), '')
  step(76)

  await entry('密码').fill(input.signup)
  await click(page, '登录')
  await visible(page.getByText('暂无会话', { exact: true }))
  await click(page, '账号设置')
  await click(page, '个人信息')
  const info = page.getByRole('region', { name: '个人信息' })
  await visible(info)
  assert.deepEqual(await info.locator('.info-row bdi').allTextContents(), ['新朋友', result.lightchat_id, '未知'])
  const image = info.locator('.avatar')
  await image.evaluate(el => el.decode())
  assert((await image.getAttribute('src')).includes(result.icon.slice(6, -4)))
  await click(page, '账号设置')
  await click(page, '退出登录')
  await visible(button(page, '登录'))
  step(77)
  return result
}

async function verifyPasswordReset(page, { email, lightchat_id: handle }) {
  const entry = label => page.getByLabel(label, { exact: true })
  const replies = []
  page.on('response', response => {
    if (new URL(response.url()).pathname === '/reset_pwd') replies.push(response)
  })
  await click(page, '忘记密码')
  assert(await entry('LightChat ID').evaluate(el => el === document.activeElement))
  assert(await page.locator('.login').evaluate(el => el.offsetWidth === 354 && el.offsetHeight === 538))
  await shot(page, 'reset')
  await click(page, '确认')
  await visible(page.getByText('LightChat ID 不能为空'))
  await entry('LightChat ID').fill('unknown')
  await entry('邮箱').fill(email)
  await click(page, '获取')
  await visible(page.getByText('验证码已发送到邮箱，请注意查收'))
  assert.equal(await entry('验证码').inputValue(), '')
  const code = readMailCode()
  await page.setViewportSize({ width: 390, height: 844 })
  assert(await page.locator('.login').evaluate(el => el.scrollWidth <= el.clientWidth))
  await shot(page, 'mobile-reset')
  await entry('新密码').fill(input.reset.slice(0, 5))
  await click(page, '显示新密码')
  assert.equal(await entry('新密码').getAttribute('type'), 'text')
  await click(page, '隐藏新密码')
  await click(page, '确认')
  await visible(page.getByText('密码长度应为 6 至 15 位'))
  assert.equal(replies.length, 0)
  step(78)

  await entry('新密码').fill(input.reset)
  await entry('验证码').fill(code)
  await click(page, '确认')
  await visible(page.getByText('LightChat ID 与邮箱不匹配'))
  assert.deepEqual(await replies[0].json(), { error: 1007 })
  assert(await entry('验证码').inputValue() === code)
  assert(await entry('新密码').inputValue() === input.reset)
  await entry('LightChat ID').fill(' ' + handle + ' ')
  await entry('新密码').press('Enter')
  await visible(page.getByRole('heading', { name: '重置成功' }))
  await visible(page.getByText('5 秒后返回登录'))
  assert.equal(replies.length, 2)
  assert.deepEqual(await replies[1].json(), { error: 0, email, lightchat_id: handle })
  await click(page, '返回登录')
  assert.equal(await entry('邮箱').inputValue(), email)
  assert.equal(await entry('密码').inputValue(), '')
  step(79)

  await page.setViewportSize({ width: 1280, height: 800 })
  await entry('密码').fill(input.signup)
  await click(page, '登录')
  await visible(page.getByRole('alert'))
  assert.equal(await entry('密码').inputValue(), '')
  await entry('密码').fill(input.reset)
  await click(page, '登录')
  await visible(page.getByText('暂无会话', { exact: true }))
  await click(page, '账号设置')
  await click(page, '个人信息')
  const info = page.getByRole('region', { name: '个人信息' })
  await visible(info)
  assert.deepEqual(await info.locator('.info-row bdi').allTextContents(), ['新朋友', handle, '未知'])
  await click(page, '账号设置')
  await click(page, '退出登录')
  await visible(button(page, '登录'))
  step(80)
}

async function verifyAvatar(page, registered, profiles, logins) {
  const open = async () => {
    await login(page, 'sample', input.reset)
    await visible(page.getByText('暂无会话', { exact: true }))
    await click(page, '账号设置')
    await click(page, '个人信息')
    await visible(button(page, '头像'))
  }
  const logout = async () => {
    await click(page, '账号设置')
    await click(page, '退出登录')
    await visible(button(page, '登录'))
  }
  await open()
  const initial = profiles.length
  const portrait = page.locator('.portrait-row .avatar')
  const original = await portrait.getAttribute('src')
  const dialog = page.getByRole('dialog')
  const select = async (name, mimeType, buffer) => {
    const chooser = page.waitForEvent('filechooser')
    await click(page, '更换头像')
    await (await chooser).setFiles({ name, mimeType, buffer })
  }
  const images = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 600
    canvas.height = 400
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#e36759'
    ctx.fillRect(0, 0, 300, 400)
    ctx.fillStyle = '#4386bd'
    ctx.fillRect(300, 0, 300, 400)
    return ['image/png', 'image/jpeg', 'image/webp'].map(type => canvas.toDataURL(type).split(',')[1])
  })
  let attempts = 0
  const replies = []
  page.on('response', response => {
    if (new URL(response.url()).pathname === '/avatar/upload') replies.push(response)
  })
  await page.route('**/avatar/upload', async route => {
    if (++attempts === 1) return route.fulfill({ status: 500, json: { error: 4 } })
    return route.continue()
  })
  await click(page, '头像')
  assert(await dialog.locator('.avatar').evaluate(el => el.offsetWidth === 220 && el.offsetHeight === 220))
  assert.equal(await dialog.locator('.avatar').getAttribute('src'), original)
  await click(page, '取消')
  await click(page, '头像')
  await select('bad.png', 'image/png', Buffer.from('sample'))
  await visible(page.getByText('无法读取图片，请重新选择'))
  await select('sample.png', 'image/png', Buffer.from(images[0], 'base64'))
  const frame = page.getByRole('group', { name: '移动或缩放选区' })
  await visible(frame)
  const before = await frame.boundingBox()
  const view = await dialog.locator('canvas').boundingBox()
  assert.deepEqual(before, { x: view.x + 150, y: view.y + 50, width: 300, height: 300 })
  await shot(page, 'avatar')
  await page.mouse.move(before.x + 80, before.y + 80)
  await page.mouse.down()
  await page.mouse.move(before.x + 115, before.y + 95)
  await page.mouse.up()
  const moved = await frame.boundingBox()
  assert.equal(moved.x, before.x + 35)
  assert.equal(moved.y, before.y + 15)
  await page.mouse.move(moved.x + 300, moved.y + 300)
  await page.mouse.down()
  await page.mouse.move(moved.x + 240, moved.y + 240)
  await page.mouse.up()
  assert.equal((await frame.boundingBox()).width, 240)
  await frame.press('ArrowLeft')
  assert.equal((await frame.boundingBox()).x, moved.x - 4)
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  // 一行两个像素的 24 位 BMP。每行按四字节对齐。
  const bmp = Buffer.alloc(62)
  bmp.write('BM')
  bmp.writeUInt32LE(bmp.length, 2)
  bmp.writeUInt32LE(54, 10)
  bmp.writeUInt32LE(40, 14)
  bmp.writeInt32LE(2, 18)
  bmp.writeInt32LE(1, 22)
  bmp.writeUInt16LE(1, 26)
  bmp.writeUInt16LE(24, 28)
  bmp.writeUInt32LE(8, 34)
  bmp[56] = bmp[57] = 255
  for (const [name, type, data] of [
    ['test.BMP', 'image/bmp', bmp],
    ['test.webp', 'image/webp', Buffer.from(images[2], 'base64')],
    ['test.jpeg', 'image/jpeg', Buffer.from(images[1], 'base64')],
  ]) {
    await click(page, '头像')
    await select(name, type, data)
    await visible(frame)
    await click(page, '取消')
  }
  assert.equal(attempts, 0)
  assert.equal(profiles.length, initial)
  step(81)

  await page.setViewportSize({ width: 390, height: 844 })
  await click(page, '头像')
  await select('sample.jpg', 'image/jpeg', Buffer.from(images[1], 'base64'))
  await visible(frame)
  assert(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth))
  await shot(page, 'mobile-avatar')
  await click(page, '确定')
  await visible(page.getByText('头像上传失败，请重试'))
  assert.equal(profiles.length, initial)
  assert.equal(await portrait.getAttribute('src'), original)
  const preview = await dialog.locator('.avatar').getAttribute('src')
  assert(preview.startsWith('data:image/png;base64,'))
  assert(await dialog.locator('.avatar').evaluate(async image => {
    await image.decode()
    const ctx = document.createElement('canvas').getContext('2d')
    ctx.canvas.width = ctx.canvas.height = 300
    ctx.drawImage(image, 0, 0)
    const at = x => ctx.getImageData(x, 0, 1, 1).data
    return image.naturalWidth === 300 && image.naturalHeight === 300 &&
      [0, 143].every(x => at(x)[0] > 200 && at(x)[3] === 255) &&
      [156, 299].every(x => at(x)[2] > 160 && at(x)[3] === 255)
  }))
  step(82)

  await click(page, '重试')
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(attempts, 2)
  const upload = await replies[1].json()
  assert.equal(upload.error, 0)
  assert.match(upload.media_url, /^media:\/\/avatar\/avatar_[0-9a-f]{32}$/)
  assert.equal(profiles.length, initial + 1)
  const saved = profiles.at(-1)
  assert.equal(saved.uid, registered.uid)
  assert.equal(saved.icon, upload.media_url)
  assert.equal(saved.error, 0)
  assert.equal(await portrait.getAttribute('src'), preview)
  assert.equal(await page.locator('.sidebar .avatar').getAttribute('src'), preview)
  await click(page, '头像')
  assert.equal(await dialog.locator('.avatar').getAttribute('src'), preview)
  await click(page, '取消')
  step(83)

  await page.setViewportSize({ width: 1280, height: 800 })
  await logout()
  await open()
  assert.equal(logins.at(-1), upload.media_url)
  await page.locator('.portrait-row .avatar[src^="blob:"]').waitFor()
  assert(await portrait.evaluate(async image => {
    await image.decode()
    return image.naturalWidth === 300 && image.naturalHeight === 300
  }))
  assert.deepEqual(await page.locator('.info-row bdi').allTextContents(), ['新朋友', registered.lightchat_id, '未知'])
  await logout()
  step(84)
}

async function verifyUnreadTotals(page) {
  const narrow = { width: 390, height: 844 }
  await page.setViewportSize(narrow)
  const start = leftReads.length
  await login(page, 'sample20', input.twenty)
  await visible(button(page, /小雨/).getByLabel('98 条未读'))
  await visible(button(page, /小林/).getByLabel('2 条未读'))
  await verifyTotal(page, 100)
  await shot(page, 'mobile-unread')
  await page.getByLabel('搜索会话').fill('小林')
  await button(page, /小雨/).waitFor({ state: 'detached' })
  await verifyTotal(page, 100)
  await click(page, '联系人')
  await click(page, '联系人分组')
  await page.setViewportSize({ width: 1280, height: 800 })
  await visible(button(page, /小林/))
  await verifyTotal(page, 100)
  await shot(page, 'unread')
  assert.equal(leftReads.length, start)
  step(111)

  await page.setViewportSize(narrow)
  await click(page, '会话')
  await click(page, /小林/)
  await visible(page.getByRole('log').locator('p').nth(1))
  await page.getByLabel('2 条未读', { exact: true }).waitFor({ state: 'detached' })
  await click(page, '返回会话列表')
  await visible(button(page, /小雨/).getByLabel('98 条未读'))
  await verifyTotal(page, 98)
  assert.deepEqual(leftReads.slice(start), [[1029, 14], [1039, 14]])
  await click(page, '账号设置')
  await click(page, '退出登录')
  await visible(button(page, '登录'))
  assert.equal(await page.locator('.chat-count').count(), 0)
  step(112)
}

async function verifyDisconnect(page, retries) {
  await page.setViewportSize({ width: 390, height: 844 })
  await login(page, 'eight', input.eight)
  await visible(button(page, /乙/))
  // 正常登录后才开始拦截。每次重连都等浏览器发出鉴权请求再断开。
  retries.block = true
  const receiver = [...sockets.keys()].at(-1)
  receiver.destroy()
  await visible(page.getByText('正在重连…', { exact: true }))
  assert.equal(await page.locator('.login').count(), 0)
  await button(page, '登录').waitFor({ state: 'visible', timeout: 45000 })
  await signedOut(page, '八号', '乙')
  assert.equal(retries.count, 5)
  assert.equal(await page.getByRole('alert').textContent(), '连接已断开，请重新登录。')
  await shot(page, 'mobile-disconnected')
  step(113)
}

async function check(browser) {
  const options = { viewport: { width: 1280, height: 800 }, locale: 'zh-CN' }
  const [left, right] = await Promise.all([browser.newPage(options), browser.newPage(options)])
  assert.notEqual(left.context(), right.context())
  // 暂扣首次查找应答和第一次消息确认，所有请求均经真实网关到达 ChatServer。
  let firstPage = false
  const applicationPages = []
  const approvals = []
  const deletions = []
  const profiles = []
  const loginIcons = []
  const accepted = []
  const histories = new Map()
  const requests = []
  let releaseSearch
  let dropFileAck = true
  let confirmations = 0
  let offlineNotice = false
  const retries = { block: false, count: 0 }
  await left.routeWebSocket('**/ws/*', client => {
    if (retries.block) {
      client.onMessage(frame => {
        if (JSON.parse(frame).id === 1005) retries.count++
        return client.close()
      })
      return
    }
    const upstream = client.connectToServer()
    client.onMessage(frame => {
      const { id, body } = JSON.parse(frame)
      if (id === 1029 || id === 1039) leftReads.push([id, body.thread_id])
      upstream.send(frame)
    })
    let held
    upstream.onMessage(frame => {
      const { id, body } = JSON.parse(frame)
      if (id === 1011) requests.push(body)
      if (id === 1014) approvals.push(body)
      if (id === 1044) deletions.push(body)
      if (id === 1006 && body.error === 0) loginIcons.push(body.icon)
      if (id === 1038) profiles.push(body)
      if (id === 1030 && approvals.at(-1)?.thread_id === body.thread_id && body.chat_datas) {
        histories.set(body.thread_id, body.chat_datas)
      }
      if (id === 1006 && body.uid === 10) {
        firstPage = body.apply_more && body.apply_list?.length === 10 &&
          body.apply_list.every(item => !('remark' in item) && !('request_remark' in item))
      }
      if (id === 1048 && body.uid === 10) {
        const [entry] = body.apply_list ?? []
        applicationPages.push(firstPage && body.apply_more === false && body.apply_list?.length === 1 &&
          entry?.uid === 8 && !('remark' in entry) && !('request_remark' in entry) && [entry.status, entry.desc])
      }
      if (id === 1008 && !releaseSearch) {
        releaseSearch = () => client.send(frame)
        return
      }
      if (id === 1024 && body.error === 0) leftBeats++
      if (id === 1021 && body.uid === 8 && body.error === 0) offlineNotice = true
      if (id !== 1018) return client.send(frame)
      if (dropFileAck && body.chat_datas?.[0]?.file_id) {
        dropFileAck = false
        return
      }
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
      if (id === 1029 || id === 1039) rightReads.push([id, body.thread_id])
      if (id === 1029) cursors.push(body.message_id)
    })
    socket.on('framereceived', ({ payload }) => {
      const { id, body } = JSON.parse(payload)
      if (id === 1024 && body.error === 0) rightBeats++
      if (id === 1015) accepted.push(body)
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
  await verifyEmailCode(left, right)
  await Promise.all([login(left, 'seven', input.seven), login(right, 'eleven', input.eleven)])
  await verifyDelete(left, right, deletions)
  await login(right, 'eight', input.eight)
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
  assert.equal(await left.getByRole('alert').count(), 0)
  await login(left, 'seven', input.eight)
  await visible(left.getByRole('alert'))
  await signedOut(left, '七号', newRemark)
  step(26)

  for (const socket of sockets.keys()) socket.destroy()
  await visible(right.getByText('正在重连…', { exact: true }))
  await right.context().setOffline(true)
  await click(right, '账号设置')
  await click(right, '退出登录')
  await right.context().setOffline(false)
  await signedOut(right, '八号', '乙')
  assert.equal(await right.getByRole('alert').count(), 0)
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
  assert(offlineNotice)
  assert.equal(await left.getByRole('alert').textContent(), '账号已在别处登录，请重新登录。')
  assert.equal(await left.getByLabel('邮箱', { exact: true }).inputValue(), '')
  await shot(left, 'replaced')
  await visible(right.getByRole('log').getByText(input.messages.at(-1), { exact: true }))
  assert.deepEqual(await right.getByRole('log').locator('p').allTextContents(), input.messages)
  assert.equal(sockets.size, 1)
  const [replacement] = sockets.values()
  assert.equal(original !== replacement, input.twoNodes)
  await click(right, '账号设置')
  await click(right, '退出登录')
  step(29)
  await verifyFirstChat(left, right)
  assert.deepEqual(applicationPages, [[0, '我是 八号']])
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
  assert.deepEqual(applicationPages, [[0, '我是 八号'], [0, '第二次申请']])
  assert.equal(await left.getByLabel('10 条待处理好友申请').count(), 2)
  assert.equal(await left.locator('.friend-notice').count(), 0)
  await verifyApproval(left, right, approvals, applicationPages, histories, accepted)
  await click(left, '账号设置')
  await click(left, '退出登录')
  await visible(button(left, '登录'))
  await login(left, 'seven', input.seven)
  await visible(button(left, /同桌 🌙/))
  assert.equal(await left.locator('.thread').count(), 2)
  assert.equal(await button(left, /同事/).count(), 0)
  await click(left, '联系人')
  await click(left, '联系人分组')
  assert.equal(await left.locator('.contact').count(), 2)
  assert.equal(await button(left, /@00000008/).count(), 0)
  await click(left, '联系人分组')
  step(60)
  await click(left, '新的朋友')
  await visible(left.getByText('暂无好友申请', { exact: true }))
  assert.equal(await left.locator('.apply-count, .application').count(), 0)
  step(50)
  await verifyReadd(left, right, requests, approvals, accepted)
  await verifyOwnProfile(left, right, profiles)
  await verifyAvatarDownloads(left, right, profiles)
  await verifyAttachments(left, right)
  await verifyHistoryWindow(left, right, pages)
  const registered = await verifyRegistration(left, right)
  await verifyPasswordReset(left, registered)
  await verifyAvatar(left, registered, profiles, loginIcons)
  await verifyUnreadTotals(left)
  await verifyDisconnect(left, retries)
  assert.equal(errors, 0)
  step(114)
}

let browser
try {
  browser = await chromium.launch()
  await check(browser)
} finally {
  await browser?.close()
  await server.close()
}
