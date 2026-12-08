type DialogKind = 'alert' | 'confirm' | 'prompt'

type DialogRequest = {
  kind: DialogKind
  message: string
  defaultValue?: string
  resolve: (value: string | boolean | null | undefined) => void
}

const queue: DialogRequest[] = []
let active = false

function renderNext() {
  if (active || queue.length === 0) return
  active = true
  const request = queue.shift()!
  const backdrop = document.createElement('div')
  backdrop.className = 'app-dialog-backdrop'
  const panel = document.createElement('section')
  panel.className = 'app-dialog-panel'
  panel.setAttribute('role', 'dialog')
  panel.setAttribute('aria-modal', 'true')
  panel.setAttribute('aria-labelledby', 'app-dialog-title')

  const title = document.createElement('h2')
  title.id = 'app-dialog-title'
  title.textContent = request.kind === 'alert' ? '提示' : request.kind === 'confirm' ? '请确认' : '请输入'
  const message = document.createElement('p')
  message.className = 'app-dialog-message'
  message.textContent = request.message
  panel.append(title, message)

  let input: HTMLTextAreaElement | null = null
  if (request.kind === 'prompt') {
    input = document.createElement('textarea')
    input.className = 'app-dialog-input'
    input.rows = 3
    input.value = request.defaultValue ?? ''
    input.setAttribute('aria-label', request.message)
    panel.append(input)
  }

  const actions = document.createElement('div')
  actions.className = 'app-dialog-actions'
  const cancel = document.createElement('button')
  cancel.type = 'button'
  cancel.textContent = '取消'
  const confirm = document.createElement('button')
  confirm.type = 'button'
  confirm.className = 'primary'
  confirm.textContent = request.kind === 'alert' ? '知道了' : '确认'
  if (request.kind !== 'alert') actions.append(cancel)
  actions.append(confirm)
  panel.append(actions)
  backdrop.append(panel)
  document.body.append(backdrop)

  let onKey: ((event: KeyboardEvent) => void) | null = null
  const finish = (value: string | boolean | null | undefined) => {
    if (onKey) document.removeEventListener('keydown', onKey)
    backdrop.remove()
    active = false
    request.resolve(value)
    window.setTimeout(renderNext, 0)
  }
  cancel.addEventListener('click', () => finish(request.kind === 'prompt' ? null : false))
  confirm.addEventListener('click', () => finish(request.kind === 'prompt' ? input!.value : true))
  backdrop.addEventListener('mousedown', event => {
    if (event.target === backdrop && request.kind !== 'alert') finish(request.kind === 'prompt' ? null : false)
  })
  onKey = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && request.kind !== 'alert') {
      event.preventDefault()
      finish(request.kind === 'prompt' ? null : false)
    }
    if (event.key === 'Enter' && request.kind !== 'prompt') {
      event.preventDefault()
      finish(true)
    }
  }
  document.addEventListener('keydown', onKey)
  window.setTimeout(() => (input ?? confirm).focus(), 0)
}

function enqueue(kind: DialogKind, message: unknown, defaultValue?: unknown) {
  return new Promise<string | boolean | null | undefined>(resolve => {
    queue.push({ kind, message: String(message ?? ''), defaultValue: defaultValue == null ? '' : String(defaultValue), resolve })
    renderNext()
  })
}

export const dialog = {
  alert: async (message: unknown) => { await enqueue('alert', message) },
  confirm: async (message: unknown) => Boolean(await enqueue('confirm', message)),
  prompt: async (message: unknown, defaultValue?: unknown) => (await enqueue('prompt', message, defaultValue)) as string | null,
}
