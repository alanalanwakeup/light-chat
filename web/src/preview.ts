import type { Session, Conversation } from './client'

const threads: Conversation[] = [
  {
    id: 1,
    peer: { id: 1, handle: 'demo_01', name: '苏晴', remark: '苏晴', publicName: '晴天', sex: 2 },
    messages: [
      { id: 1, mine: false, text: '周末去湖边露营怎么样？🏕️', time: '10:18' },
      { id: 2, mine: true, text: '好呀！还是上次那片松树林吗？', time: '10:20' },
      { id: 3, mine: false, text: '对，那边刚好可以看到日落。', time: '10:21' },
      { id: 4, mine: false, text: '我带帐篷和折叠椅，你带相机吧。', time: '10:21' },
      { id: 5, mine: true, text: '没问题，我再带点咖啡和水果 ☕', time: '10:23' },
      { id: 6, mine: false, text: '太好了，周六下午两点见！', time: '10:24' },
    ],
  },
  {
    id: 2,
    peer: { id: 2, handle: 'demo_02', name: '陈默', publicName: '陈默', sex: 1 },
    messages: [
      { id: 7, mine: true, text: '下班一起去看展吗？', time: '09:38' },
      { id: 8, mine: false, text: '好，我在美术馆门口等你。', time: '09:42' },
    ],
  },
  {
    id: 3,
    peer: { id: 3, handle: 'demo_03', name: '小满', publicName: '小满' },
    messages: [{ id: 9, mine: false, text: '窗台上的薄荷发芽了 🌱', time: '09:15' }],
  },
  {
    id: 4,
    peer: { id: 4, handle: 'demo_04', name: '许知远', publicName: '许知远' },
    messages: [{ id: 10, mine: false, text: '昨天的照片已经整理好啦', time: '08:56' }],
  },
  {
    id: 5,
    peer: { id: 5, handle: 'demo_05', name: 'Ada', publicName: 'Ada' },
    messages: [{ id: 11, mine: true, text: '待会儿发你歌单。', time: '08:30' }],
  },
  { id: 6, peer: { id: 6, handle: 'demo_06', name: '周扬', publicName: '周扬' }, messages: [] },
]

// 仅用于界面预览。数据保留在内存中，不访问网络或浏览器存储。
export function previewSession(): Session {
  const controller = new AbortController()
  return {
    account: { id: 0, name: '林夏' },
    contacts: threads.map(thread => thread.peer),
    demo: true,
    closed: controller.signal,
    conversations: async () => threads,
    close: () => controller.abort(),
  }
}
