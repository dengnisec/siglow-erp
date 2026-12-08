import { X } from 'lucide-react'
import { ReactNode } from 'react'

export default function Modal({title,children,onClose}:{title:string;children:ReactNode;onClose:()=>void}){
  return <div className="modal-backdrop" onMouseDown={e=>{if(e.target===e.currentTarget)onClose()}}><section className="modal"><header><h2>{title}</h2><button className="icon-btn" type="button" aria-label="关闭弹窗" title="关闭" onClick={onClose}><X size={19}/></button></header>{children}</section></div>
}
