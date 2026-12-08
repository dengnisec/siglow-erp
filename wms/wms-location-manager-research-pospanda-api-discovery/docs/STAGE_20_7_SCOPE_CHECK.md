# Stage Scope Check — Stage 20.7 Inventory Alerts & Warehouse Operations Dashboard

## 14 题回答

1. **本阶段解决的仓库问题是什么？**  
   统一库存风险与运营异常的预警、KPI、趋势、可解释行动建议与处理工作流，形成只读运营中心。

2. **是否属于 WMS 核心功能？**  
   是。属于 WMS 库存预警与运营分析。

3. **是否与当前路线顺序一致？**  
   是。20.6 PASS 后进入 20.7；不开始 21.0。

4. **是否包含 ERP？** 否  
5. **是否包含 Carrier？** 否  
6. **是否包含财务？** 否  
7. **是否包含采购或销售？** 否  

8. **是否修改库存？**  
   否。默认只读；仅写 Alert 状态/负责人/策略/快照/建议记录，不改 on_hand / revision / Inventory Transaction。

9. **是否绕过 InventoryService？**  
   否。本阶段不执行任何库存写入。

10. **是否会影响已完成 Stage？**  
    只复用 20.0–20.6 正式数据与指标接口；不改 Aging/ABC/Putaway/Picking/Map/CycleCount/Replenishment 正式计算结果。

11. **当前正确开发基线是什么？**  
    Stage 20.6 最终 HEAD `a934423bad3df297d52a554fdaf470b589ccee67`

12. **是否从正确 Commit 创建分支？**  
    是。`feature/warehouse-operations-dashboard-20.7` ← `a934423…`

13. **哪些功能明确不在本阶段？**  
    自动采购、自动库存调整/报废/促销、自动执行补货/移库/盘点调整、ERP、Carrier、Packing、财务、销售、Stage 21.0。

14. **完成后是否停止等待验收？**  
    是。

## 强制确认

```text
属于 WMS 库存预警与运营分析
复用 Stage 20.0 Aging
复用 Stage 20.1 ABC / XYZ / Turnover
复用 Stage 20.2 Putaway
复用 Stage 20.3 Picking
复用 Stage 20.4 Warehouse Map
复用 Stage 20.5 Cycle Count
复用 Stage 20.6 Replenishment
只产生预警、指标和行动建议
不自动修改库存
不自动创建采购单
不自动执行移库或补货
无 ERP
无 Carrier
无 Packing 扩展
无财务
无采购
无销售
不开始 Stage 21.0
```

**结论：Scope Check 通过，可继续开发。**
