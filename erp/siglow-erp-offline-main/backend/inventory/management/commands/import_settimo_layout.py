import csv
from collections import Counter, defaultdict
from decimal import Decimal
from pathlib import Path
from django.core.management.base import BaseCommand, CommandError
from django.db import transaction
from openpyxl import load_workbook
from inventory.models import InventoryLocation, StorageBin, WarehouseLayoutElement, WarehouseRack, WarehouseZone

class Command(BaseCommand):
    help = "Validate or import SETTIMO warehouse structure. Workbook stock quantities are reconciliation-only."
    def add_arguments(self, parser):
        parser.add_argument("workbook"); parser.add_argument("--apply", action="store_true"); parser.add_argument("--location-code", default="SETTIMO"); parser.add_argument("--report", default="")
    def handle(self, *args, **options):
        path=Path(options["workbook"])
        if not path.is_file(): raise CommandError("Workbook does not exist: "+str(path))
        wb=load_workbook(path,read_only=True,data_only=True)
        if "warehouse-layout-2" not in wb.sheetnames: raise CommandError("Missing warehouse-layout-2 sheet")
        rows=list(wb["warehouse-layout-2"].iter_rows(min_row=2,values_only=True)); parsed=[]; goods=[]; errors=[]
        for index,row in enumerate(rows,start=2):
            aisle=str(row[4] or "").strip().upper(); zone=str(row[5] or "").strip().zfill(2); level=str(row[6] or "").strip().zfill(2); position=str(row[7] or "").strip().zfill(2); code=str(row[3] or "").strip(); kind=str(row[9] or "none").strip().lower()
            if not code or not aisle or not zone or not level or not position: errors.append("row %s missing structure coordinate"%index); continue
            parsed.append({"row":index,"code":code,"aisle":aisle,"zone":zone,"level":int(level),"position":int(position),"kind":kind})
            for code_col,qty_col in ((10,11),(12,13),(14,15)):
                sku=str(row[code_col] or "").strip()
                if sku and sku not in ("0","-","passage","pillar"): goods.append({"row":index,"bin_code":code,"sku":sku,"quantity":row[qty_col] or 0})
        counts=Counter(item["kind"] for item in parsed)
        self.stdout.write("rows=%s storage=%s passage=%s pillar=%s goods=%s errors=%s"%(len(parsed),counts["none"],counts["passage"],counts["pillar"],len(goods),len(errors)))
        report=Path(options["report"]) if options["report"] else path.with_name(path.stem+"-stock-reconciliation.csv"); report.parent.mkdir(parents=True,exist_ok=True)
        with report.open("w",newline="",encoding="utf-8-sig") as handle:
            writer=csv.DictWriter(handle,fieldnames=["source_row","bin_code","sku","workbook_quantity","action"]); writer.writeheader()
            for item in goods: writer.writerow({"source_row":item["row"],"bin_code":item["bin_code"],"sku":item["sku"],"workbook_quantity":item["quantity"],"action":"RECONCILE_ONLY_NOT_POSTED"})
        self.stdout.write("reconciliation_report="+str(report))
        if errors: raise CommandError("; ".join(errors[:20]))
        if not options["apply"]: self.stdout.write(self.style.WARNING("DRY RUN: no warehouse structure was written")); return
        with transaction.atomic():
            location,_=InventoryLocation.objects.update_or_create(code=options["location_code"],defaults={"name":"SETTIMO 实体仓库","kind":InventoryLocation.Kind.INTERNAL,"active":True,"purpose":"意大利 SETTIMO 主仓","system_managed":False})
            levels=defaultdict(int)
            for item in parsed:
                if item["kind"]=="none": levels[(item["aisle"],item["zone"])]=max(levels[(item["aisle"],item["zone"])],item["level"])
            zones={}; racks={}
            aisle_codes=sorted({key[0] for key in levels})
            for aisle_order,aisle in enumerate(aisle_codes,start=1):
                col=(aisle_order-1)%4; row=(aisle_order-1)//4
                zone,_=WarehouseZone.objects.update_or_create(location=location,code=aisle,defaults={"name":"通道 "+aisle,"active":True,"display_order":aisle_order,"description":"Imported from "+path.name,"map_x":Decimal(str(2+col*24.5)),"map_y":Decimal(str(2+row*19.5)),"map_width":Decimal("22.5"),"map_height":Decimal("17.5"),"map_color":"#DDE7F7"})
                zones[aisle]=zone
            for order,key in enumerate(sorted(levels),start=1):
                aisle,zone_code=key; rack_number=int(zone_code) if zone_code.isdigit() else order; rack_col=(rack_number-1)%5; rack_row=(rack_number-1)//5
                rack,_=WarehouseRack.objects.update_or_create(zone=zones[aisle],aisle_code=aisle,code=zone_code,defaults={"name":"区 "+zone_code,"active":True,"display_order":rack_number,"levels":levels[key],"map_x":Decimal(str(3+rack_col*19)),"map_y":Decimal(str(8+rack_row*17)),"map_width":Decimal("16"),"map_height":Decimal("12")})
                racks[key]=rack
            bin_count=element_count=0
            for order,item in enumerate(parsed,start=1):
                key=(item["aisle"],item["zone"])
                if item["kind"]=="none":
                    canonical="%s-%s-%02d-%02d"%(item["aisle"],item["zone"],item["level"],item["position"])
                    StorageBin.objects.update_or_create(code=canonical,defaults={"zone":zones[item["aisle"]],"rack":racks[key],"barcode":canonical,"active":True,"pick_sequence":order,"bin_type":StorageBin.BinType.STORAGE,"shelf_level":item["level"],"aisle_code":item["aisle"],"rack_code":item["zone"],"position_number":item["position"],"capacity_quantity":None,"category_hint":"","map_x":Decimal("0"),"map_y":Decimal("0"),"map_width":Decimal("12"),"map_height":Decimal("8")}); bin_count+=1
                elif item["kind"] in ("passage","pillar"):
                    WarehouseLayoutElement.objects.update_or_create(location=location,code=item["code"],defaults={"element_type":item["kind"],"aisle_code":item["aisle"],"zone_code":item["zone"],"shelf_level":item["level"],"position_number":item["position"],"display_order":order,"source_reference":path.name}); element_count+=1
            self.stdout.write(self.style.SUCCESS("Imported location=%s zones=%s racks=%s bins=%s elements=%s; stock movements=0"%(location.code,len(zones),len(racks),bin_count,element_count)))
