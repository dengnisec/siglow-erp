import { useCallback, useEffect, useState } from 'react'
import { RefreshCcw, TrendingUp } from 'lucide-react'
import { api } from '../api'

export type LatestExchangeRate={
 id:number;rate_date:string;source_currency:string;target_currency:string
 rate_to_eur:string;eur_to_currency:string;source:string;status:'reference'|'approved';retrieved_at:string|null
}

export default function ExchangeRateTicker({token,onOpen}:{token:string;onOpen:()=>void}){
 const [rows,setRows]=useState<LatestExchangeRate[]>([])
 const [loading,setLoading]=useState(false)
 const load=useCallback(async()=>{
  setLoading(true)
  try{const payload=await api<{results:LatestExchangeRate[]}>('/exchange-rates/latest/',token);setRows(payload.results)}finally{setLoading(false)}
 },[token])
 useEffect(()=>{void load();const timer=window.setInterval(()=>void load(),60*60*1000);return()=>window.clearInterval(timer)},[load])
 const usd=rows.find(row=>row.source_currency==='USD')
 const cny=rows.find(row=>row.source_currency==='CNY')
 const date=rows[0]?.rate_date
 return <button className="exchange-rate-ticker" onClick={onOpen} title="打开汇率管理；ECB 为每工作日参考汇率，审核后方可用于业务核算">
  <TrendingUp size={16}/><span><small>ECB 参考 · {date||'待同步'}</small><b>EUR/USD {usd?Number(usd.eur_to_currency).toFixed(4):'--'}　EUR/CNY {cny?Number(cny.eur_to_currency).toFixed(4):'--'}</b></span>
  <RefreshCcw size={13} className={loading?'spin':''}/>
 </button>
}
