import { useEffect, useRef } from 'react'
import { Bold, Italic, Link, List, ListOrdered, Redo2, Underline, Undo2 } from 'lucide-react'
import { dialog } from '../dialog'

export default function RichEmailEditor({ html, onChange, placeholder = '输入邮件正文…' }: {
  html: string
  onChange: (html: string, text: string) => void
  placeholder?: string
}) {
  const editor = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (editor.current && editor.current.innerHTML !== html) editor.current.innerHTML = html
  }, [html])

  function emit() {
    const node = editor.current
    if (node) onChange(node.innerHTML, node.innerText)
  }

  function command(name: string, value?: string) {
    editor.current?.focus()
    document.execCommand(name, false, value)
    emit()
  }

  async function addLink() {
    const value = (await dialog.prompt('请输入链接地址（https://…）'))?.trim()
    if (value) command('createLink', value)
  }

  return <div className="rich-email-editor">
    <div className="rich-email-toolbar" aria-label="正文格式工具">
      <button type="button" title="撤销" onClick={() => command('undo')}><Undo2 size={15}/></button>
      <button type="button" title="重做" onClick={() => command('redo')}><Redo2 size={15}/></button>
      <span/>
      <button type="button" title="加粗" onClick={() => command('bold')}><Bold size={15}/></button>
      <button type="button" title="斜体" onClick={() => command('italic')}><Italic size={15}/></button>
      <button type="button" title="下划线" onClick={() => command('underline')}><Underline size={15}/></button>
      <button type="button" title="项目符号" onClick={() => command('insertUnorderedList')}><List size={15}/></button>
      <button type="button" title="编号列表" onClick={() => command('insertOrderedList')}><ListOrdered size={15}/></button>
      <button type="button" title="插入链接" onClick={addLink}><Link size={15}/></button>
    </div>
    <div
      ref={editor}
      className="rich-email-surface"
      contentEditable
      role="textbox"
      aria-multiline="true"
      data-placeholder={placeholder}
      suppressContentEditableWarning
      onInput={emit}
      onBlur={emit}
    />
  </div>
}
