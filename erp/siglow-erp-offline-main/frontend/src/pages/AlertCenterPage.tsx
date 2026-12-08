import {CheckCircle2,Eye} from 'lucide-react'
import CrudWorkspace from '../components/CrudWorkspace'
import {api} from '../api'
import { dialog } from '../dialog'

export default function AlertCenterPage({token}:{token:string}){return <CrudWorkspace token={token} endpoint="/operational-alerts/" eyebrow="ACTION CENTRE" title="统一预警中心" description="汇总应收、应付、SDI、接口、库存和采购异常；预警必须确认、处理并留下解决说明。" readOnly serverPagination fields={[]} columns={[
 {key:'severity',label:'级别'},{key:'category',label:'类别'},{key:'title',label:'预警'},{key:'detail',label:'说明'},{key:'due_date',label:'到期日'},{key:'assigned_to_name',label:'负责人'},{key:'status',label:'状态'},
]} extraActions={(row,reload)=><>{row.status==='open'&&<button onClick={async()=>{await api(`/operational-alerts/${row.id}/acknowledge/`,token,{method:'POST'});reload()}}><Eye size={14}/>确认</button>}{!['resolved','dismissed'].includes(String(row.status))&&<button onClick={async()=>{const note=await dialog.prompt('请输入解决说明');if(note===null)return;await api(`/operational-alerts/${row.id}/resolve/`,token,{method:'POST',body:JSON.stringify({resolution_note:note})});reload()}}><CheckCircle2 size={14}/>解决</button>}</>}/>} 
