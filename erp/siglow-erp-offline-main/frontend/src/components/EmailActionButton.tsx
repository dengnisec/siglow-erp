import {useState} from 'react'
import {Mail} from 'lucide-react'
import EmailComposerModal, {EmailContext} from './EmailComposerModal'

export default function EmailActionButton({token,context,label='邮件'}:{token:string;context:EmailContext;label?:string}){
 const [open,setOpen]=useState(false)
 return <><button type="button" onClick={e=>{e.stopPropagation();setOpen(true)}}><Mail size={15}/>{label}</button>{open&&<EmailComposerModal token={token} context={context} onClose={()=>setOpen(false)}/>}</>
}
