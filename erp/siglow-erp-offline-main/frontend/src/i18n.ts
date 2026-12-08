export type Locale='zh'|'en'|'it'

const labels:Record<string,Record<Locale,string>>={
 dashboard:{zh:'经营总览',en:'Business Overview',it:'Panoramica aziendale'},goals:{zh:'计划与目标',en:'Plans & Goals',it:'Piani e obiettivi'},
 sales:{zh:'销售管理',en:'Sales',it:'Vendite'},quotations:{zh:'报价单',en:'Quotations',it:'Preventivi'},contracts:{zh:'销售合同',en:'Sales Contracts',it:'Contratti di vendita'},
 'commercial-invoices':{zh:'商业发票',en:'Commercial Invoices',it:'Fatture commerciali'},orders:{zh:'销售订单',en:'Sales Orders',it:'Ordini di vendita'},imports:{zh:'Excel订单导入',en:'Order Import',it:'Importazione ordini'},
 proformas:{zh:'PI单据',en:'Proforma Invoices',it:'Fatture proforma'},'sales-returns':{zh:'销售退货',en:'Sales Returns',it:'Resi di vendita'},'price-lists':{zh:'客户价目表',en:'Price Lists',it:'Listini prezzi'},
 'credit-control':{zh:'信用控制',en:'Credit Control',it:'Controllo credito'},promotions:{zh:'促销与佣金',en:'Promotions',it:'Promozioni'},
 warehouse:{zh:'仓库管理',en:'Warehouse',it:'Magazzino'},picking:{zh:'仓库配货',en:'Picking',it:'Prelievo'},delivery:{zh:'DDT发货',en:'DDT Shipping',it:'Spedizioni DDT'},
 'packing-lists':{zh:'装箱单',en:'Packing Lists',it:'Packing list'},inventory:{zh:'库存流水',en:'Stock Ledger',it:'Movimenti di magazzino'},'inventory-counts':{zh:'库存盘点',en:'Stock Count',it:'Inventario'},
 'inventory-transfers':{zh:'库存调拨',en:'Stock Transfers',it:'Trasferimenti'},'inventory-holds':{zh:'库存冻结',en:'Stock Holds',it:'Blocchi scorte'},aging:{zh:'库存库龄',en:'Inventory Aging',it:'Anzianità scorte'},
 'warehouse-scanner':{zh:'扫码作业',en:'Scanning',it:'Scansione'},'storage-bins':{zh:'仓区库位',en:'Storage Bins',it:'Ubicazioni'},'warehouse-planning':{zh:'上架与移库建议',en:'Warehouse Planning',it:'Pianificazione magazzino'},
 purchasing:{zh:'采购管理',en:'Purchasing',it:'Acquisti'},replenishment:{zh:'补货建议',en:'Replenishment',it:'Riordino'},purchases:{zh:'采购单',en:'Purchase Orders',it:'Ordini di acquisto'},
 inbound:{zh:'在途货物',en:'Inbound Shipments',it:'Spedizioni in entrata'},'landed-costs':{zh:'落地成本',en:'Landed Costs',it:'Costo sbarcato'},'factory-inventory':{zh:'国内工厂库存',en:'Factory Inventory',it:'Scorte di fabbrica'},
 finance:{zh:'财务管理',en:'Finance',it:'Finanza'},invoices:{zh:'发票管理',en:'Invoices',it:'Fatture'},'credit-notes':{zh:'贷项通知单',en:'Credit Notes',it:'Note di credito'},receivables:{zh:'回款管理',en:'Receivables',it:'Incassi'},
 payables:{zh:'应付与付款',en:'Payables',it:'Debiti fornitori'},cashbook:{zh:'现金银行账',en:'Cashbook',it:'Prima nota'},'bank-reconciliation':{zh:'银行对账',en:'Bank Reconciliation',it:'Riconciliazione bancaria'},
 'customer-statements':{zh:'客户对账单',en:'Customer Statements',it:'Estratti conto clienti'},'exchange-rates':{zh:'汇率管理',en:'Exchange Rates',it:'Tassi di cambio'},commissions:{zh:'佣金结算',en:'Commission Settlement',it:'Liquidazione provvigioni'},'fixed-assets':{zh:'固定资产',en:'Fixed Assets',it:'Cespiti'},
 'master-data':{zh:'基础资料',en:'Master Data',it:'Dati anagrafici'},products:{zh:'商品资料',en:'Products',it:'Prodotti'},categories:{zh:'商品分类',en:'Product Categories',it:'Categorie prodotto'},customers:{zh:'客户资料',en:'Customers',it:'Clienti'},'customer-addresses':{zh:'客户地址簿',en:'Customer Addresses',it:'Indirizzi clienti'},suppliers:{zh:'供应商资料',en:'Suppliers',it:'Fornitori'},
 control:{zh:'系统控制',en:'System Control',it:'Controllo sistema'},approvals:{zh:'审批中心',en:'Approvals',it:'Approvazioni'},alerts:{zh:'统一预警',en:'Alerts',it:'Avvisi'},audit:{zh:'操作审计',en:'Audit Trail',it:'Registro audit'},'user-roles':{zh:'用户与权限',en:'Users & Roles',it:'Utenti e ruoli'},'email-center':{zh:'邮件中心',en:'Email Centre',it:'Centro email'},'email-inbox':{zh:'收件箱',en:'Inbox',it:'Posta in arrivo'},'email-outbound':{zh:'发件与任务',en:'Outbox & Tasks',it:'Invii e attività'},'email-templates':{zh:'邮件模板',en:'Email Templates',it:'Modelli email'},'email-accounts':{zh:'邮箱账户',en:'Mailbox Accounts',it:'Account email'},integrations:{zh:'接口中心',en:'Integrations',it:'Integrazioni'},'system-control':{zh:'期间与控制',en:'Periods & Controls',it:'Periodi e controlli'},
}
export function navLabel(id:string,locale:Locale,fallback:string){return labels[id]?.[locale]||fallback}
