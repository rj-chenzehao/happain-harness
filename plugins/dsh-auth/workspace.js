const periodic = setInterval(checkSession, 5000)
addEventListener('pagehide', () => clearInterval(periodic), { once: true })

async function checkSession() {
  try {
    const response = await fetch('/auth/session', { cache: 'no-store' })
    if (response.status === 401) location.replace('/login')
  } catch {
    // A disconnected browser retries on the next interval.
  }
}

const trigger = document.createElement('button')
trigger.textContent = '工作区文件'
Object.assign(trigger.style, { position: 'fixed', bottom: '12px', right: '12px', zIndex: '1000' })
const panel = document.createElement('dialog')
panel.setAttribute('aria-label', '工作区文件')
const heading = document.createElement('h2')
heading.textContent = '工作区文件'
const pathText = document.createElement('p')
const status = document.createElement('p')
status.setAttribute('role', 'status')
const items = document.createElement('ul')
const folder = document.createElement('input')
folder.placeholder = '新建目录名称'
folder.setAttribute('aria-label', '新建目录名称')
const upload = document.createElement('input')
upload.type = 'file'
upload.setAttribute('aria-label', '上传文件')

let currentPath = []
function url(path) {
  return '/auth/files?' + new URLSearchParams({ path: path.join('/') })
}
function button(label, action) {
  const element = document.createElement('button')
  element.type = 'button'
  element.textContent = label
  element.addEventListener('click', action)
  return element
}
async function refresh(path = currentPath) {
  status.textContent = ''
  try {
    const response = await fetch(url(path))
    if (!response.ok) throw new Error('List failed')
    const result = await response.json()
    currentPath = path
    pathText.textContent = '/' + path.join('/')
    items.replaceChildren()
    const rows = []
    if (path.length) rows.push(button('上一级', () => void refresh(path.slice(0, -1))))
    for (const entry of result.entries) {
      const target = [...path, entry.name]
      if (entry.kind === 'directory') rows.push(button(entry.name, () => void refresh(target)))
      else {
        const link = document.createElement('a')
        link.textContent = entry.name
        link.href = url(target)
        rows.push(link)
      }
    }
    for (const row of rows) {
      const item = document.createElement('li')
      item.append(row)
      items.append(item)
    }
  } catch {
    status.textContent = '读取目录失败，请重试。'
  }
}
async function mutate(method, name, body) {
  if (!name || /[\\/]/.test(name)) { status.textContent = '请输入单个文件或目录名称。'; return }
  try {
    const response = await fetch(url([...currentPath, name]), { method, body })
    if (!response.ok) throw new Error('File operation failed')
    folder.value = ''
    upload.value = ''
    await refresh()
  } catch {
    status.textContent = '文件操作失败，请确认名称可用，上传文件不超过 25 MiB。'
  }
}

const logout = document.createElement('form')
logout.method = 'post'
logout.action = '/auth/logout'
const submit = document.createElement('button')
submit.textContent = '退出登录'
logout.append(submit)
panel.append(heading, pathText, items, folder, button('创建', () => void mutate('POST', folder.value.trim())),
  upload, button('上传', () => { const file = upload.files?.[0]; if (file) void mutate('PUT', file.name, file) }),
  status, button('关闭', () => panel.close()), logout)
trigger.addEventListener('click', () => { panel.showModal(); void refresh() })
document.body.append(trigger, panel)
