import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Conversation, Message } from './client'

const batchSize = 20

// 缓存按服务端编号升序排列。编号可以不连续，未确认消息使用字符串标识。
function pageStart(messages: readonly Message[], end: number) {
  let start = end
  let count = 0
  for (let i = end - 1; i >= 0 && count < batchSize; i--) {
    if (typeof messages[i].id !== 'number') continue
    start = i
    count++
  }
  return start
}

export function useHistoryWindow(thread: Conversation, visible: boolean) {
  const { messages } = thread
  const ref = useRef<HTMLDivElement>(null)
  const anchor = useRef<{ node: Element, top: number } | null>(null)
  const [oldest, setOldest] = useState<number>()
  const [following, setFollowing] = useState(true)
  const lastBottom = useRef(0)

  const { start, rows } = useMemo(() => {
    // 初次分页同步时保持最近一批。开始向上阅读后固定首条，避免新消息挤掉旧气泡。
    const pinned = oldest === undefined ? -1 : messages.findIndex(m => m.id === oldest)
    const start = pinned < 0 ? pageStart(messages, messages.length) : pinned
    const rows = start === 0 ? messages : messages.filter((m, i) => i >= start || typeof m.id === 'string')
    return { start, rows }
  }, [messages, oldest])

  function prepend(element: HTMLDivElement) {
    const earlier = pageStart(messages, start)
    const id = messages[earlier]?.id
    if (earlier === start || typeof id !== 'number' || anchor.current) return
    const node = element.children[rows.findIndex(m => typeof m.id === 'number')]
    if (!node) return
    anchor.current = { node, top: node.getBoundingClientRect().top }
    setOldest(id)
    setFollowing(false)
  }

  function onScroll() {
    const element = ref.current
    if (!visible || !element?.clientHeight) return
    const { scrollTop, scrollHeight, clientHeight } = element
    const bottom = scrollHeight - clientHeight - scrollTop <= 1
    setFollowing(bottom)
    if (bottom) {
      lastBottom.current = scrollTop
      return
    }
    const id = messages[start]?.id
    if (oldest === undefined && typeof id === 'number') setOldest(id)
    if (scrollTop <= 0) prepend(element)
  }

  useLayoutEffect(() => {
    const element = ref.current
    const previous = anchor.current
    anchor.current = null
    if (!visible || !element) return
    if (previous && element.contains(previous.node)) {
      // 按同一气泡的实际位移补偿，兼容不同高度、浏览器自动定位和同时追加的新消息。
      element.scrollTop += previous.node.getBoundingClientRect().top - previous.top
      if (element.scrollHeight <= element.clientHeight) setFollowing(true)
    } else if (following) {
      // 好友关系提示会改变可视高度。只在仍贴着原底部或新底部时跟随，
      // 避免应答先于 scroll 事件到达时撤销用户刚做的上滚。
      const bottom = element.scrollHeight - element.clientHeight
      if (element.scrollTop + 1 < Math.min(lastBottom.current, bottom)) return
      element.scrollTop = bottom
      lastBottom.current = bottom
    }
  }, [thread, rows, visible, following])

  // 高屏可能容得下整批，向上滚轮时没有原生 scroll 事件。
  function onWheel(event: React.WheelEvent<HTMLDivElement>) {
    const element = event.currentTarget
    if (visible && event.deltaY < 0 && element.scrollHeight <= element.clientHeight) prepend(element)
  }

  function follow() {
    lastBottom.current = 0
    setFollowing(true)
  }

  return { rows, following, follow, props: { ref, onScroll, onWheel } }
}
