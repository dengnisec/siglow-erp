import { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { ChevronLeft, ChevronRight, Download, Filter, History, ImageOff, Pencil, Plus, RefreshCw, Search, SlidersHorizontal, Upload, X, ZoomIn } from 'lucide-react'
import { api, Page } from '../api'
import Modal from '../components/Modal'
import Notice from '../components/Notice'

type Product = {
  id:number; sku:string; source_reference:string; ean:string; attach_barcodes:string; image_url:string
  source_system:string; source_id:string; supplier:number|null; discount_type_code:number|null; tax_rate:number|null; tax_rate_name:string
  name_zh:string; name_it:string; name_en:string; no_discount:boolean; tax_type_name:string
  vat_rate:string; retail_price:string; wholesale_price:string; sell_price_3:string; sell_price_4:string; sell_price_5:string; commission_rate:string
  purchase_price:string; fob_price:string|null; average_purchase_price:string|null; purchase_discount:string|null
  last_purchase_quantity:string|null; last_purchase_date:string|null
  last_receipt_quantity:string|null; last_receipt_date:string|null
  damaged_quantity:string|null; stock_source_updated_at:string|null; no_stock:boolean
  sales_unit_code:number|null; sales_uom:number|null; sales_uom_code:string; sales_uom_name:string; package_quantity:string|null; units_per_case:number
  stock_quantity:string; frozen_quantity:string; reserved_quantity:string; available_quantity:string
  source_min_stock:string|null; source_max_stock:string|null
  category:number|null; category_path:string; category_code:string; category_name:string; supplier_name:string; position_code:string; base_uom:string
  weight_kg:string|null;gross_weight_kg:string|null;net_weight_kg:string|null;length_cm:string|null;width_cm:string|null;height_cm:string|null;volume_cbm:string|null
  remark:string; source_created_at:string|null; source_updated_at:string|null
  image_thumbnail_name:string; image_main_name:string; active:boolean; safety_stock_pending:boolean; requires_lot_tracking:boolean; requires_expiry_date:boolean
}

type Supplier = {id:number;code:string;name:string;active:boolean}
type Category = {id:number;code:string;name_zh:string;level:number;active:boolean}
type TaxRate = {id:number;code:string;name:string;rate:string;is_exempt:boolean;active:boolean}
type UnitOfMeasure = {id:number;code:string;name_zh:string;name_it:string;kind:string;base_multiplier:string;active:boolean}
type PurchaseHistory = {id:number;posted_at:string;shipment:string;purchase_order:string;quantity:string;base_unit_cost_eur:string;landed_unit_cost_eur:string;total_unit_cost_eur:string;cost_status:string}

type Filters = {reference:string;ean:string;barcode:string;name:string;category:string;supplier:string;position:string;stock_min:string;stock_max:string;active:string}
const emptyFilters:Filters={reference:'',ean:'',barcode:'',name:'',category:'',supplier:'',position:'',stock_min:'',stock_max:'',active:'true'}
const money=(value:string|null)=>value===null||value===''?'—':new Intl.NumberFormat('it-IT',{style:'currency',currency:'EUR',minimumFractionDigits:3,maximumFractionDigits:3}).format(Number(value))
const number=(value:string|number|null)=>value===null||value===''?'—':new Intl.NumberFormat('it-IT',{maximumFractionDigits:3}).format(Number(value))
const inventoryNumber=(value:string|number|null)=>value===null||value===''?'—':new Intl.NumberFormat('it-IT',{maximumFractionDigits:0}).format(Number(value))
const dateTime=(value:string|null)=>value?new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}).format(new Date(value)):'—'

function ProductImage({url,token,alt}:{url:string;token:string;alt:string}){
  const [src,setSrc]=useState('')
  const [failed,setFailed]=useState(false)
  const [expanded,setExpanded]=useState(false)
  const [retryKey,setRetryKey]=useState(0)
  useEffect(()=>{
    const controller=new AbortController()
    let objectUrl=''
    let retryTimer=0
    let attempts=0
    setSrc('');setFailed(false)
    if(!url){setFailed(true);return()=>controller.abort()}
    const load=()=>{
      attempts+=1
      fetch(url,{headers:{Authorization:`Token ${token}`},signal:controller.signal})
        .then(response=>{if(!response.ok)throw new Error(`Image ${response.status}`);return response.blob()})
        .then(blob=>{objectUrl=URL.createObjectURL(blob);setSrc(objectUrl)})
        .catch(error=>{
          if(error.name==='AbortError')return
          if(attempts<3){retryTimer=window.setTimeout(load,attempts*500);return}
          setFailed(true)
        })
    }
    const startTimer=window.setTimeout(load,Math.min(900,retryKey?0:Math.floor(Math.random()*900)))
    return()=>{controller.abort();window.clearTimeout(startTimer);window.clearTimeout(retryTimer);if(objectUrl)URL.revokeObjectURL(objectUrl)}
  },[url,token,retryKey])
  if(failed||!url)return <button type="button" className="product-image-cell image-missing" onClick={()=>url&&setRetryKey(value=>value+1)} title={url?'重新加载图片':'暂无图片'}><ImageOff size={18}/><small>{url?'重新加载':'暂无图片'}</small></button>
  if(!src)return <div className="product-image-cell image-loading"><span/></div>
  return <>
    <button type="button" className="product-image-cell has-image product-image-button" onClick={()=>setExpanded(true)} title="点击放大图片"><img src={src} alt={alt} loading="lazy"/><ZoomIn className="image-zoom-mark" size={15}/></button>
    {expanded&&createPortal(<div className="image-lightbox" role="dialog" aria-modal="true" aria-label={`${alt} 大图预览`} onClick={()=>setExpanded(false)}><button type="button" className="image-lightbox-close" onClick={()=>setExpanded(false)} aria-label="关闭大图"><X size={24}/></button><img src={src} alt={alt} onClick={event=>event.stopPropagation()}/></div>,document.body)}
  </>
}


const columns=[
  ['image','图片'],['source_reference','货号'],['ean','条码'],['attach_barcodes','附属码'],['name_zh','商品名称'],['name_en','描述'],
  ['no_discount','无折扣'],['tax_type_name','税收类型'],['vat_rate','VAT税率'],['retail_price','销售价1'],['wholesale_price','销售价2'],['sell_price_3','销售价3'],['sell_price_4','销售价4'],['sell_price_5','销售价5'],['commission_rate','佣金率'],
  ['purchase_price','采购价'],['fob_price','FOB价格'],['average_purchase_price','平均采购价'],['purchase_discount','采购折扣'],
  ['sales_uom_code','销售单位'],['package_quantity','整包数量'],['units_per_case','整箱数量'],['stock_quantity','主仓库存'],
  ['frozen_quantity','冻结库存'],['reserved_quantity','已预留'],['available_quantity','可用库存'],['damaged_quantity','残损库存'],
  ['last_receipt_quantity','最后实际到货数'],['last_purchase_quantity','上次采购数量'],['last_purchase_date','上次采购日期'],['stock_source_updated_at','库存更新时间'],
  ['source_min_stock','库存下限'],['source_max_stock','库存上限'],['category_name','分类'],['category_code','分类编码'],['supplier_name','供应商'],
  ['weight_kg','单件重量kg'],['gross_weight_kg','毛重kg'],['net_weight_kg','净重kg'],['length_cm','长cm'],['width_cm','宽cm'],['height_cm','高cm'],['volume_cbm','体积m³'],
  ['position_code','货位编码'],['base_uom','计量单位'],['no_stock','不计库存'],['remark','备注'],['source_created_at','创建日期'],['source_updated_at','更新时间'],['active','状态'],
] as const
type ColumnKey=(typeof columns)[number][0]
const columnViews={
  overview:['image','source_reference','ean','name_zh','retail_price','stock_quantity','frozen_quantity','reserved_quantity','available_quantity','position_code','active'],
  sales:['image','source_reference','ean','name_zh','retail_price','wholesale_price','sell_price_3','sell_price_4','sell_price_5','vat_rate','commission_rate','available_quantity','active'],
  inventory:['image','source_reference','ean','name_zh','package_quantity','units_per_case','stock_quantity','frozen_quantity','reserved_quantity','available_quantity','damaged_quantity','last_receipt_quantity','stock_source_updated_at','position_code','active'],
  purchasing:['image','source_reference','ean','name_zh','purchase_price','fob_price','average_purchase_price','purchase_discount','last_purchase_quantity','last_purchase_date','last_receipt_quantity','supplier_name','source_min_stock','source_max_stock','active'],
  logistics:['image','source_reference','ean','name_zh','sales_uom_code','package_quantity','units_per_case','weight_kg','gross_weight_kg','net_weight_kg','length_cm','width_cm','height_cm','volume_cbm','position_code','base_uom','active'],
  all:columns.map(([key])=>key),
} satisfies Record<string,readonly ColumnKey[]>
type ColumnView=keyof typeof columnViews
const sortable=new Set(['source_reference','ean','name_zh','retail_price','wholesale_price','sell_price_3','package_quantity','units_per_case','stock_quantity','frozen_quantity','reserved_quantity','available_quantity','last_receipt_quantity','source_min_stock','source_max_stock','category_name','position_code','source_created_at','source_updated_at'])

const blankProduct=():Product=>({
  id:0,sku:'',source_reference:'',ean:'',attach_barcodes:'',image_url:'',source_system:'manual',source_id:'',supplier:null,discount_type_code:0,tax_rate:null,tax_rate_name:'',
  name_zh:'',name_it:'',name_en:'',no_discount:true,tax_type_name:'Iva22',vat_rate:'22',retail_price:'0',wholesale_price:'0',sell_price_3:'0',sell_price_4:'0',sell_price_5:'0',commission_rate:'0',
  purchase_price:'0',fob_price:null,average_purchase_price:null,purchase_discount:null,last_purchase_quantity:null,last_purchase_date:null,last_receipt_quantity:null,last_receipt_date:null,damaged_quantity:null,
  stock_source_updated_at:null,no_stock:false,sales_unit_code:0,sales_uom:null,sales_uom_code:'',sales_uom_name:'',package_quantity:null,units_per_case:1,stock_quantity:'0',frozen_quantity:'0',reserved_quantity:'0',available_quantity:'0',source_min_stock:null,source_max_stock:null,
  category:null,category_path:'',category_code:'',category_name:'',supplier_name:'',position_code:'',base_uom:'PCS',remark:'',source_created_at:null,source_updated_at:null,
  weight_kg:null,gross_weight_kg:null,net_weight_kg:null,length_cm:null,width_cm:null,height_cm:null,volume_cbm:null,
  image_thumbnail_name:'',image_main_name:'',active:true,safety_stock_pending:false,requires_lot_tracking:false,requires_expiry_date:false,
})
const dateInput=(value:string|null)=>value?value.slice(0,16):''
const optional=(value:string|null)=>value===null||String(value).trim()===''?null:value

export default function ProductMasterPage({token}:{token:string}){
  const [data,setData]=useState<Page<Product>>({count:0,results:[]})
  const [search,setSearch]=useState('')
  const [filters,setFilters]=useState<Filters>(emptyFilters)
  const [filtersOpen,setFiltersOpen]=useState(false)
  const [columnView,setColumnView]=useState<ColumnView>('overview')
  const [ordering,setOrdering]=useState('source_reference')
  const [page,setPage]=useState(1)
  const [pageSize,setPageSize]=useState(50)
  const [selected,setSelected]=useState<Set<number>>(new Set())
  const [editing,setEditing]=useState<Product|null>(null)
  const [imageFile,setImageFile]=useState<File|null>(null)
  const [imagePreviewUrl,setImagePreviewUrl]=useState('')
  const [suppliers,setSuppliers]=useState<Supplier[]>([])
  const [categories,setCategories]=useState<Category[]>([])
  const [taxRates,setTaxRates]=useState<TaxRate[]>([])
  const [units,setUnits]=useState<UnitOfMeasure[]>([])
  const [historyProduct,setHistoryProduct]=useState<Product|null>(null)
  const [purchaseHistory,setPurchaseHistory]=useState<PurchaseHistory[]>([])
  const [historyLoading,setHistoryLoading]=useState(false)
  const [notice,setNotice]=useState('')
  const [error,setError]=useState('')
  const [loading,setLoading]=useState(false)
  const query=useMemo(()=>{
    const params=new URLSearchParams({page:String(page),page_size:String(pageSize),ordering})
    if(search.trim())params.set('search',search.trim())
    Object.entries(filters).forEach(([key,value])=>{if(value.trim())params.set(key,value.trim())})
    return params.toString()
  },[search,filters,ordering,page,pageSize])

  async function load(){setLoading(true);try{setData(await api<Page<Product>>(`/products/?${query}`,token));setError('')}catch(e){setError((e as Error).message)}finally{setLoading(false)}}
  useEffect(()=>{const timer=window.setTimeout(()=>void load(),220);return()=>window.clearTimeout(timer)},[query,token])
  useEffect(()=>{void api<Page<Supplier>>('/suppliers/',token).then(result=>setSuppliers(result.results.filter(item=>item.active))).catch(e=>setError((e as Error).message))},[token])
  useEffect(()=>{void api<Page<Category>>('/product-categories/?page_size=200',token).then(result=>setCategories(result.results.filter(item=>item.active))).catch(e=>setError((e as Error).message))},[token])
  useEffect(()=>{void api<Page<TaxRate>>('/tax-rates/?page_size=200',token).then(result=>setTaxRates(result.results.filter(item=>item.active))).catch(e=>setError((e as Error).message))},[token])
  useEffect(()=>{void api<Page<UnitOfMeasure>>('/units-of-measure/?page_size=200',token).then(result=>setUnits(result.results.filter(item=>item.active))).catch(e=>setError((e as Error).message))},[token])
  useEffect(()=>{setPage(1)},[search,filters,pageSize])
  useEffect(()=>()=>{if(imagePreviewUrl)URL.revokeObjectURL(imagePreviewUrl)},[imagePreviewUrl])
  const pages=Math.max(1,Math.ceil(data.count/pageSize))
  const historyTrend=useMemo(()=>{
    const rows=[...purchaseHistory].reverse()
    const values=rows.map(row=>Number(row.total_unit_cost_eur)).filter(Number.isFinite)
    if(!values.length)return null
    const minimum=Math.min(...values),maximum=Math.max(...values),first=values[0],latest=values[values.length-1]
    const range=Math.max(maximum-minimum,0.000001)
    const points=values.map((value,index)=>`${values.length===1?50:(index/(values.length-1))*100},${88-((value-minimum)/range)*72}`).join(' ')
    return {minimum,maximum,first,latest,change:latest-first,points,count:values.length}
  },[purchaseHistory])
  const visibleColumns=useMemo(()=>{const keys=new Set<ColumnKey>(columnViews[columnView] as readonly ColumnKey[]);return columns.filter(([key])=>keys.has(key))},[columnView])
  const pageIds=data.results.map(row=>row.id)
  const allSelected=pageIds.length>0&&pageIds.every(id=>selected.has(id))
  const setFilter=(key:keyof Filters,value:string)=>setFilters(current=>({...current,[key]:value}))
  const toggleSort=(key:string)=>{if(!sortable.has(key))return;setOrdering(current=>current===key?`-${key}`:key);setPage(1)}
  const openEditor=(product:Product)=>{setEditing(product);setImageFile(null);setImagePreviewUrl('');setNotice('');setError('')}
  const closeEditor=()=>{setEditing(null);setImageFile(null);setImagePreviewUrl('')}
  async function openPurchaseHistory(product:Product){setHistoryProduct(product);setPurchaseHistory([]);setHistoryLoading(true);setError('');try{setPurchaseHistory(await api<PurchaseHistory[]>(`/products/${product.id}/purchase-history/`,token))}catch(e){setError((e as Error).message)}finally{setHistoryLoading(false)}}
  const chooseImage=(file:File|null)=>{
    if(!file){setImageFile(null);setImagePreviewUrl('');return}
    if(file.size>10*1024*1024){setImageFile(null);setImagePreviewUrl('');setError('商品图片不能超过 10 MB');return}
    if(!['image/jpeg','image/png','image/webp','image/gif'].includes(file.type)){setImageFile(null);setImagePreviewUrl('');setError('只允许上传 JPG、PNG、WebP 或 GIF 图片');return}
    setImageFile(file);setImagePreviewUrl(URL.createObjectURL(file));setError('')
  }
  async function save(e:React.FormEvent){
    e.preventDefault();if(!editing)return
    const creating=editing.id===0
    const payload={
      sku:editing.sku.trim(),source_reference:editing.source_reference.trim()||editing.sku.trim(),ean:editing.ean.trim(),attach_barcodes:editing.attach_barcodes,
      name_zh:editing.name_zh.trim(),name_it:editing.name_it,name_en:editing.name_en,retail_price:editing.retail_price,wholesale_price:editing.wholesale_price,
      sell_price_3:editing.sell_price_3,sell_price_4:editing.sell_price_4,sell_price_5:editing.sell_price_5,commission_rate:editing.commission_rate,purchase_price:editing.purchase_price,fob_price:optional(editing.fob_price),average_purchase_price:optional(editing.average_purchase_price),
      purchase_discount:optional(editing.purchase_discount),last_purchase_quantity:optional(editing.last_purchase_quantity),last_purchase_date:optional(editing.last_purchase_date),
      damaged_quantity:optional(editing.damaged_quantity),tax_rate:editing.tax_rate,vat_rate:editing.vat_rate,tax_type_name:editing.tax_type_name,discount_type_code:editing.discount_type_code,
      sales_unit_code:editing.sales_unit_code,sales_uom:editing.sales_uom,package_quantity:optional(editing.package_quantity),units_per_case:editing.units_per_case,source_min_stock:optional(editing.source_min_stock),
      source_max_stock:optional(editing.source_max_stock),category:editing.category,category_name:editing.category_name,category_code:editing.category_code,supplier:editing.supplier,
      weight_kg:optional(editing.weight_kg),gross_weight_kg:optional(editing.gross_weight_kg),net_weight_kg:optional(editing.net_weight_kg),length_cm:optional(editing.length_cm),width_cm:optional(editing.width_cm),height_cm:optional(editing.height_cm),volume_cbm:optional(editing.volume_cbm),
      position_code:editing.position_code,base_uom:editing.base_uom,no_stock:editing.no_stock,requires_lot_tracking:editing.requires_lot_tracking,requires_expiry_date:editing.requires_expiry_date,remark:editing.remark,active:editing.active,
    }
    try{
      let body:BodyInit=JSON.stringify(payload)
      if(imageFile){
        const form=new FormData()
        Object.entries(payload).forEach(([key,value])=>form.append(key,value===null?'':String(value)))
        form.append('uploaded_image',imageFile)
        body=form
      }
      await api<Product>(creating?'/products/':`/products/${editing.id}/`,token,{method:creating?'POST':'PATCH',body})
      const reference=payload.source_reference
      closeEditor();setNotice(creating?'商品已新增':'商品资料已更新');setError('')
      if(creating){setSearch(reference);setFilters(emptyFilters);setPage(1)}else await load()
    }catch(e){setError((e as Error).message)}
  }
  async function exportProducts(){
    const response=await fetch('/api/v1/products/export-xlsx/',{headers:{Authorization:`Token ${token}`}})
    if(!response.ok){setError('商品导出失败');return}
    const url=URL.createObjectURL(await response.blob());const anchor=document.createElement('a');anchor.href=url;anchor.download='siglow-products.xlsx';anchor.click();URL.revokeObjectURL(url)
  }
  async function importProducts(file:File|null){
    if(!file)return
    const body=new FormData();body.append('file',file)
    try{const result=await api<{created:number;updated:number}>('/products/import-xlsx/',token,{method:'POST',body});setNotice(`导入完成：新增 ${result.created}，更新 ${result.updated}`);await load()}catch(e){setError((e as Error).message)}
  }
  function renderCell(row:Product,key:string){
    if(key==='image')return <ProductImage url={row.image_url} token={token} alt={row.source_reference||row.sku}/>
    if(key==='no_discount')return <input type="checkbox" checked={row.no_discount} readOnly aria-label="无折扣"/>
    if(['retail_price','wholesale_price','sell_price_3','sell_price_4','sell_price_5','purchase_price','fob_price','average_purchase_price'].includes(key))return money(row[key as keyof Product] as string)
    if(key==='commission_rate')return `${number(row.commission_rate)}%`
    if(key==='last_receipt_quantity')return row.last_receipt_quantity===null?'—':<div className="name-cell"><strong>{inventoryNumber(row.last_receipt_quantity)}</strong><small>{row.last_receipt_date||'—'}</small></div>
    if(['package_quantity','units_per_case','source_min_stock','source_max_stock','damaged_quantity','last_purchase_quantity','purchase_discount','weight_kg','gross_weight_kg','net_weight_kg','length_cm','width_cm','height_cm','volume_cbm'].includes(key))return number(row[key as keyof Product] as string|number|null)
    if(key==='stock_quantity'||key==='available_quantity'){
      const value=Number(row[key])
      return <span className={value<0?'stock-negative':value===0?'stock-zero':'stock-positive'}>{inventoryNumber(row[key])}</span>
    }
    if(key==='frozen_quantity'){
      const value=Number(row.frozen_quantity)
      return <span className={value>0?'stock-frozen':'stock-zero'}>{inventoryNumber(row.frozen_quantity)}{value>0&&<small className="inventory-freeze-badge">冻结中</small>}</span>
    }
    if(key==='reserved_quantity')return <span className={Number(row.reserved_quantity)>0?'stock-reserved':'stock-zero'}>{inventoryNumber(row.reserved_quantity)}</span>
    if(key==='sales_uom_code')return row.sales_uom_code?`${row.sales_uom_code} · ${row.sales_uom_name}`:'—'
    if(key==='vat_rate')return `${number(row.vat_rate)}%`
    if(key==='no_stock')return <input type="checkbox" checked={row.no_stock} readOnly aria-label="不计库存"/>
    if(key==='source_created_at'||key==='source_updated_at'||key==='last_purchase_date'||key==='stock_source_updated_at')return <span className="date-cell">{dateTime(row[key])}</span>
    if(key==='active')return <span className={`status-dot ${row.active?'on':'off'}`}>{row.active?'启用':'停用'}</span>
    if(key==='source_reference')return <div className="reference-cell"><strong>{row.source_reference||row.sku}</strong><small>{row.sku!==row.source_reference?row.sku:''}</small></div>
    if(key==='name_zh')return <div className="name-cell" title={row.name_zh}>{row.name_zh||'—'}{row.safety_stock_pending&&<small>安全库存待核</small>}</div>
    return String(row[key as keyof Product]??'—')||'—'
  }
  const filterFor=(key:string)=>{
    const mapping:Record<string,keyof Filters>={source_reference:'reference',ean:'ean',attach_barcodes:'barcode',name_zh:'name',category_name:'category',supplier_name:'supplier',position_code:'position'}
    const filterKey=mapping[key]
    if(filterKey)return <input aria-label={`${key}筛选`} value={filters[filterKey]} onChange={e=>setFilter(filterKey,e.target.value)} placeholder="筛选"/>
    if(key==='stock_quantity')return <div className="range-filter"><input aria-label="最低库存" value={filters.stock_min} onChange={e=>setFilter('stock_min',e.target.value)} placeholder="最低"/><input aria-label="最高库存" value={filters.stock_max} onChange={e=>setFilter('stock_max',e.target.value)} placeholder="最高"/></div>
    if(key==='active')return <select aria-label="状态筛选" value={filters.active} onChange={e=>setFilter('active',e.target.value)}><option value="all">全部</option><option value="true">启用</option><option value="false">停用</option></select>
    return null
  }
  return <section className="panel product-master-panel">
    <div className="product-master-head"><div><span className="eyebrow">商品资料</span><h2>商品资料</h2><p>共 {data.count.toLocaleString()} 条商品 · 当前页 {data.results.length} 条 · 已选 {selected.size} 条</p></div><button className="primary" onClick={()=>openEditor(blankProduct())}><Plus size={16}/>新增商品</button></div>
    <div className="product-toolbar"><label className="product-search"><Search size={17}/><input value={search} onChange={e=>setSearch(e.target.value)} placeholder="搜索货号、条码、附属码、名称或备注"/></label><label className="product-view-select">业务视图<select value={columnView} onChange={e=>setColumnView(e.target.value as ColumnView)}><option value="overview">常用资料</option><option value="sales">销售</option><option value="inventory">库存</option><option value="purchasing">采购</option><option value="logistics">物流</option><option value="all">全部字段</option></select></label><div className="product-toolbar-actions"><button className={filtersOpen?'active':''} onClick={()=>setFiltersOpen(v=>!v)}><SlidersHorizontal size={16}/>列筛选</button><button onClick={()=>{setSearch('');setFilters(emptyFilters);setOrdering('source_reference')}}><X size={16}/>清除</button><button onClick={()=>void exportProducts()}><Download size={16}/>导出</button><label className="product-import-button"><Upload size={16}/>导入<input type="file" accept=".xlsx" onChange={e=>void importProducts(e.target.files?.[0]||null)}/></label><button onClick={()=>void load()} disabled={loading}><RefreshCw size={16} className={loading?'spin':''}/>刷新</button></div><label className="page-size">每页<select value={pageSize} onChange={e=>setPageSize(Number(e.target.value))}><option>50</option><option>100</option><option>200</option></select></label></div>
    <Notice text={notice}/><Notice text={error} kind="error"/>
    <div className="product-grid-wrap"><table className="product-grid"><thead><tr><th className="select-col sticky-select"><input type="checkbox" checked={allSelected} onChange={()=>setSelected(current=>{const next=new Set(current);pageIds.forEach(id=>allSelected?next.delete(id):next.add(id));return next})} aria-label="选择当前页"/></th>{visibleColumns.map(([key,label])=><th key={key} className={`${key==='image'?'sticky-image':''} ${key==='source_reference'?'sticky-reference':''} col-${key}`}><button className="column-head" onClick={()=>toggleSort(key)}><span>{label}</span>{sortable.has(key)&&<span className="sort-mark">{ordering===key?'↑':ordering===`-${key}`?'↓':''}</span>}<Filter size={13}/></button></th>)}<th className="action-col">操作</th></tr>{filtersOpen&&<tr className="filter-row"><th className="sticky-select"/>{visibleColumns.map(([key])=><th key={key} className={`${key==='image'?'sticky-image':''} ${key==='source_reference'?'sticky-reference':''} col-${key}`}>{filterFor(key)}</th>)}<th/></tr>}</thead><tbody>{data.results.map(row=><tr key={row.id} className={selected.has(row.id)?'selected':''}><td className="select-col sticky-select"><input type="checkbox" checked={selected.has(row.id)} onChange={()=>setSelected(current=>{const next=new Set(current);next.has(row.id)?next.delete(row.id):next.add(row.id);return next})} aria-label={`选择 ${row.source_reference}`}/></td>{visibleColumns.map(([key])=><td key={key} className={`${key==='image'?'sticky-image':''} ${key==='source_reference'?'sticky-reference':''} col-${key}`}>{renderCell(row,key)}</td>)}<td className="action-col"><button className="table-action" onClick={()=>void openPurchaseHistory(row)}><History size={14}/>历次价格</button><button className="table-action" onClick={()=>openEditor(row)}><Pencil size={14}/>编辑</button></td></tr>)}</tbody></table>{!loading&&data.results.length===0&&<div className="empty">没有符合当前筛选条件的商品</div>}{loading&&<div className="grid-loading">正在读取商品资料…</div>}</div>
    <footer className="product-pagination"><span>第 {data.count?(page-1)*pageSize+1:0}–{Math.min(page*pageSize,data.count)} 条，共 {data.count.toLocaleString()} 条</span><div><button disabled={page<=1} onClick={()=>setPage(p=>p-1)}><ChevronLeft size={16}/>上一页</button><b>{page} / {pages}</b><button disabled={page>=pages} onClick={()=>setPage(p=>p+1)}>下一页<ChevronRight size={16}/></button></div></footer>
    {editing&&<Modal title={`${editing.id?'编辑':'新增'}商品${editing.id?` · ${editing.source_reference}`:''}`} onClose={closeEditor}>
      <form className="product-form" onSubmit={save}>
        <fieldset className="product-form-section">
          <legend>基础资料</legend>
          <div className="form-grid">
            <label>内部 SKU<input required readOnly={editing.id!==0} value={editing.sku} onChange={e=>setEditing({...editing,sku:e.target.value})}/></label>
            <label>货号<input required readOnly={editing.id!==0&&editing.source_system==='panda'} value={editing.source_reference} onChange={e=>setEditing({...editing,source_reference:e.target.value})}/></label>
            <label>条码<input value={editing.ean} onChange={e=>setEditing({...editing,ean:e.target.value})}/></label>
            <label>附属码<input value={editing.attach_barcodes} onChange={e=>setEditing({...editing,attach_barcodes:e.target.value})}/></label>
            <label>商品名称<input required value={editing.name_zh} onChange={e=>setEditing({...editing,name_zh:e.target.value})}/></label>
            <label>意大利语名称<input value={editing.name_it} onChange={e=>setEditing({...editing,name_it:e.target.value})}/></label>
            <label className="wide-field">描述<textarea value={editing.name_en} onChange={e=>setEditing({...editing,name_en:e.target.value})}/></label>
          </div>
        </fieldset>
        <fieldset className="product-form-section">
          <legend>价格与税务</legend>
          <div className="form-grid">
            <label>销售价 1<input type="number" step="0.0001" value={editing.retail_price} onChange={e=>setEditing({...editing,retail_price:e.target.value})}/></label>
            <label>销售价 2<input type="number" step="0.0001" value={editing.wholesale_price} onChange={e=>setEditing({...editing,wholesale_price:e.target.value})}/></label>
            <label>销售价 3<input type="number" step="0.0001" value={editing.sell_price_3} onChange={e=>setEditing({...editing,sell_price_3:e.target.value})}/></label>
            <label>销售价 4<input type="number" step="0.0001" value={editing.sell_price_4} onChange={e=>setEditing({...editing,sell_price_4:e.target.value})}/></label>
            <label>销售价 5<input type="number" step="0.0001" value={editing.sell_price_5} onChange={e=>setEditing({...editing,sell_price_5:e.target.value})}/></label>
            <label>佣金率 %<input type="number" step="0.01" value={editing.commission_rate} onChange={e=>setEditing({...editing,commission_rate:e.target.value})}/></label>
            <label>采购价<input type="number" min="0" step="0.0001" value={editing.purchase_price} onChange={e=>setEditing({...editing,purchase_price:e.target.value})}/></label>
            <label>FOB 价格<input type="number" min="0" step="0.0001" value={editing.fob_price??''} onChange={e=>setEditing({...editing,fob_price:e.target.value})}/></label>
            <label>平均采购价<input type="number" step="0.0001" value={editing.average_purchase_price??''} onChange={e=>setEditing({...editing,average_purchase_price:e.target.value})}/></label>
            <label>采购折扣<input type="number" step="0.0001" value={editing.purchase_discount??''} onChange={e=>setEditing({...editing,purchase_discount:e.target.value})}/></label>
            <label>税收类型<select value={editing.tax_rate??''} onChange={e=>{const item=taxRates.find(rate=>rate.id===Number(e.target.value));setEditing({...editing,tax_rate:item?.id??null,tax_type_name:item?.code??'',vat_rate:item?.rate??editing.vat_rate})}}><option value="">未绑定税率主数据</option>{taxRates.map(rate=><option key={rate.id} value={rate.id}>{rate.code} · {rate.name} · {rate.rate}%</option>)}</select></label>
            <label>VAT 税率 %<input type="number" step="0.01" value={editing.vat_rate} readOnly={Boolean(editing.tax_rate)} onChange={e=>setEditing({...editing,vat_rate:e.target.value})}/></label>
            <label className="checkbox-field"><input type="checkbox" checked={editing.no_discount} onChange={e=>setEditing({...editing,no_discount:e.target.checked,discount_type_code:e.target.checked?0:2})}/>无折扣</label>
          </div>
        </fieldset>
        <fieldset className="product-form-section">
          <legend>包装与库存资料</legend>
          <div className="form-grid">
            <label>销售单位<select value={editing.sales_uom??''} onChange={e=>{const unit=units.find(item=>item.id===Number(e.target.value));setEditing({...editing,sales_uom:e.target.value?Number(e.target.value):null,sales_uom_code:unit?.code||'',sales_uom_name:unit?.name_zh||''})}}><option value="">未指定</option>{units.map(unit=><option key={unit.id} value={unit.id}>{unit.code} · {unit.name_zh}</option>)}</select></label>
            <label>中包数量<input type="number" step="0.001" value={editing.package_quantity??''} onChange={e=>setEditing({...editing,package_quantity:e.target.value})}/></label>
            <label>一箱数量<input type="number" min="1" step="1" value={editing.units_per_case} onChange={e=>setEditing({...editing,units_per_case:Number(e.target.value)})}/></label>
            <label>单件重量 kg<input type="number" min="0" step="0.0001" value={editing.weight_kg??''} onChange={e=>setEditing({...editing,weight_kg:e.target.value})}/></label>
            <label>毛重 kg<input type="number" min="0" step="0.0001" value={editing.gross_weight_kg??''} onChange={e=>setEditing({...editing,gross_weight_kg:e.target.value})}/></label>
            <label>净重 kg<input type="number" min="0" step="0.0001" value={editing.net_weight_kg??''} onChange={e=>setEditing({...editing,net_weight_kg:e.target.value})}/></label>
            <label>长度 cm<input type="number" step="0.01" value={editing.length_cm??''} onChange={e=>setEditing({...editing,length_cm:e.target.value})}/></label>
            <label>宽度 cm<input type="number" step="0.01" value={editing.width_cm??''} onChange={e=>setEditing({...editing,width_cm:e.target.value})}/></label>
            <label>高度 cm<input type="number" step="0.01" value={editing.height_cm??''} onChange={e=>setEditing({...editing,height_cm:e.target.value})}/></label>
            <label>体积 m³<input type="number" step="0.000001" value={editing.volume_cbm??''} onChange={e=>setEditing({...editing,volume_cbm:e.target.value})}/></label>
            <label>主仓库存<input value={inventoryNumber(editing.stock_quantity)} readOnly/></label>
            <label>冻结库存<input value={inventoryNumber(editing.frozen_quantity)} readOnly/></label>
            <label>已预留<input value={inventoryNumber(editing.reserved_quantity)} readOnly/></label>
            <label>可用库存<input value={inventoryNumber(editing.available_quantity)} readOnly/></label>
            <label>残损库存<input type="number" step="0.001" value={editing.damaged_quantity??''} onChange={e=>setEditing({...editing,damaged_quantity:e.target.value})}/></label>
            <label>库存下限<input type="number" step="0.001" value={editing.source_min_stock??''} onChange={e=>setEditing({...editing,source_min_stock:e.target.value})}/></label>
            <label>库存上限<input type="number" step="0.001" value={editing.source_max_stock??''} onChange={e=>setEditing({...editing,source_max_stock:e.target.value})}/></label>
            <label>最后实际到货数<input value={inventoryNumber(editing.last_receipt_quantity)} readOnly/></label>
            <label>最后到货日期<input value={editing.last_receipt_date||'—'} readOnly/></label>
            <label>上次采购数量<input type="number" step="0.001" value={editing.last_purchase_quantity??''} onChange={e=>setEditing({...editing,last_purchase_quantity:e.target.value})}/></label>
            <label>上次采购日期<input type="datetime-local" value={dateInput(editing.last_purchase_date)} onChange={e=>setEditing({...editing,last_purchase_date:e.target.value||null})}/></label>
            <label>库存数据更新时间<input value={dateTime(editing.stock_source_updated_at)} readOnly/></label>
            <label className="checkbox-field"><input type="checkbox" checked={editing.no_stock} onChange={e=>setEditing({...editing,no_stock:e.target.checked})}/>不计库存</label>
            <label className="checkbox-field"><input type="checkbox" checked={editing.requires_lot_tracking} onChange={e=>setEditing({...editing,requires_lot_tracking:e.target.checked})}/>配货时强制批次号</label>
            <label className="checkbox-field"><input type="checkbox" checked={editing.requires_expiry_date} onChange={e=>setEditing({...editing,requires_expiry_date:e.target.checked})}/>配货时强制有效期</label>
          </div>
        </fieldset>
        <fieldset className="product-form-section">
          <legend>分类与仓储</legend>
          <div className="form-grid">
            <label>分类<select value={editing.category??''} onChange={e=>{const category=categories.find(item=>item.id===Number(e.target.value));setEditing({...editing,category:e.target.value?Number(e.target.value):null,category_code:category?.code||'',category_name:category?.name_zh||''})}}><option value="">未指定</option>{categories.map(item=><option key={item.id} value={item.id}>{'—'.repeat(Math.max(0,item.level-1))}{item.code} · {item.name_zh}</option>)}</select></label>
            <label>分类路径<input value={editing.category_path||editing.category_name||'—'} readOnly/></label>
            <label>供应商<select value={editing.supplier??''} onChange={e=>setEditing({...editing,supplier:e.target.value?Number(e.target.value):null,supplier_name:suppliers.find(item=>item.id===Number(e.target.value))?.name||''})}><option value="">未指定</option>{suppliers.map(item=><option key={item.id} value={item.id}>{item.code} · {item.name}</option>)}</select></label>
            <label>货位编码<input value={editing.position_code} onChange={e=>setEditing({...editing,position_code:e.target.value})}/></label>
            <label>计量单位<input value={editing.base_uom} onChange={e=>setEditing({...editing,base_uom:e.target.value})}/></label>
            <label className="wide-field">备注<textarea value={editing.remark} onChange={e=>setEditing({...editing,remark:e.target.value})}/></label>
          </div>
        </fieldset>
        <fieldset className="product-form-section source-section">
          <legend>来源与状态</legend>
          <div className="form-grid">
            <label>图片<div className="form-image-preview"><ProductImage url={imagePreviewUrl||editing.image_url} token={token} alt={editing.source_reference||editing.sku||'商品图片'}/></div></label>
            <label className="image-upload-field">上传或替换图片<input type="file" accept=".jpg,.jpeg,.png,.webp,.gif,image/jpeg,image/png,image/webp,image/gif" onChange={event=>chooseImage(event.target.files?.[0]||null)}/><small>{imageFile?`待上传：${imageFile.name}`:'支持 JPG、PNG、WebP、GIF，最大 10 MB'}</small></label>
            <label>来源系统<input value={editing.source_system||'manual'} readOnly/></label>
            <label>PANDA 来源 ID<input value={editing.source_id||'—'} readOnly/></label>
            <label>来源创建时间<input value={dateTime(editing.source_created_at)} readOnly/></label>
            <label>来源更新时间<input value={dateTime(editing.source_updated_at)} readOnly/></label>
            <label className="checkbox-field"><input type="checkbox" checked={editing.active} onChange={e=>setEditing({...editing,active:e.target.checked})}/>启用商品</label>
          </div>
        </fieldset>
        <div className="form-actions"><button type="button" onClick={closeEditor}>取消</button><button className="primary">{editing.id?'保存修改':'创建商品'}</button></div>
      </form>
    </Modal>}
    {historyProduct&&<Modal title={`历次到货成本 · ${historyProduct.source_reference||historyProduct.sku}`} onClose={()=>setHistoryProduct(null)}>{historyTrend&&<section className="purchase-history-trend"><div className="purchase-history-metrics"><div><span>到货批次</span><b>{historyTrend.count}</b></div><div><span>最低成本</span><b>{money(String(historyTrend.minimum))}</b></div><div><span>最高成本</span><b>{money(String(historyTrend.maximum))}</b></div><div><span>最新较首次</span><b className={historyTrend.change>0?'cost-up':historyTrend.change<0?'cost-down':''}>{historyTrend.change>0?'+':''}{money(String(historyTrend.change))}</b></div></div><div className="purchase-history-chart" role="img" aria-label="到货单位成本变化趋势"><svg viewBox="0 0 100 100" preserveAspectRatio="none"><line x1="0" y1="88" x2="100" y2="88"/><polyline points={historyTrend.points}/></svg><small>按入账时间由早到晚 · 纵轴为最终到货成本/件</small></div></section>}<div className="table-wrap"><table><thead><tr><th>入账时间</th><th>到货单</th><th>采购单</th><th>数量</th><th>采购单价 EUR</th><th>分摊费用/件</th><th>最终到货成本/件</th><th>成本状态</th></tr></thead><tbody>{purchaseHistory.map(row=><tr key={row.id}><td>{dateTime(row.posted_at)}</td><td>{row.shipment||'—'}</td><td>{row.purchase_order||'—'}</td><td>{number(row.quantity)}</td><td>{money(row.base_unit_cost_eur)}</td><td>{money(row.landed_unit_cost_eur)}</td><td><b>{money(row.total_unit_cost_eur)}</b></td><td>{row.cost_status==='landed'?'已最终核算':'暂估'}</td></tr>)}</tbody></table>{historyLoading&&<div className="grid-loading">正在读取历次价格…</div>}{!historyLoading&&!purchaseHistory.length&&<div className="empty">暂无已入账的到货成本记录</div>}</div><div className="form-actions"><button type="button" onClick={()=>setHistoryProduct(null)}>关闭</button></div></Modal>}
  </section>
}
