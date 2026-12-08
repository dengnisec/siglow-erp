import CrudWorkspace from '../components/CrudWorkspace'
export default function AuditLogPage({token}:{token:string}){return <CrudWorkspace token={token} endpoint="/audit-events/" eyebrow="AUDIT TRAIL" title="操作审计" description="按操作人、动作、业务对象和关联编号查询关键变更；审计记录只读，不允许在业务界面删除。" readOnly serverPagination fields={[]} columns={[
 {key:'occurred_at',label:'时间'},{key:'actor_name',label:'操作人'},{key:'action',label:'动作'},{key:'entity_type',label:'对象类型'},{key:'entity_id',label:'对象编号'},{key:'source',label:'来源'},{key:'correlation_id',label:'关联号'},
]}/>} 
