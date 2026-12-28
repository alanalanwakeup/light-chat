const { ipcRenderer } = require('electron')

// 只报告当前页面的布局，由主进程决定窗口大小。
window.addEventListener('DOMContentLoaded', () => {
  const root = document.getElementById('root')
  root.classList.add('desktop')
  let last
  function update() {
    const page = root.firstElementChild
    if (!page) return
    const layout = page.matches('.inbox') ? 'chat' : page.matches('.reset-password') ? 'reset' : 'login'
    if (last !== layout) ipcRenderer.send('layout', layout)
    last = layout
  }
  new MutationObserver(update).observe(root, { childList: true, subtree: true, attributeFilter: ['class'] })
  update()
})
