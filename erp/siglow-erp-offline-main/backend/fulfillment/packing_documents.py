from io import BytesIO
import re
from xml.sax.saxutils import escape

from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.units import mm
from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle
from reportlab.lib.styles import getSampleStyleSheet


def build_packing_list_pdf(packing):
    buffer=BytesIO(); styles=getSampleStyleSheet()
    quotation_number = packing.quotation.document_number if packing.quotation_id else "-"
    order_number = packing.order.number if packing.order_id else "-"
    source_label = "DDT" if packing.delivery_note_id else "QUOTATION"
    source_number = packing.delivery_note.number if packing.delivery_note_id else quotation_number
    story=[Table([
        [Paragraph("<b>SIGLOW</b><br/><font size='8'>WHOLESALE ERP</font>",styles["Title"]),
         Paragraph(f"<para align='right'><b>PACKING LIST</b><br/>{escape(packing.number)}<br/>{packing.issue_date}</para>",styles["Normal"])],
    ],colWidths=[92*mm,82*mm],style=TableStyle([("VALIGN",(0,0),(-1,-1),"TOP"),("LINEBELOW",(0,0),(-1,0),1.5,colors.HexColor("#1769D2")),("BOTTOMPADDING",(0,0),(-1,-1),10)])),Spacer(1,7*mm)]
    story.append(Table([
        [Paragraph(f"<b>CONSIGNEE</b><br/>{escape(packing.customer_name_snapshot)}<br/>{escape(packing.shipping_address_snapshot)}",styles["Normal"]),
         Paragraph(f"<b>{source_label}</b><br/>{escape(source_number)}<br/><b>ORDER</b><br/>{escape(order_number)}",styles["Normal"])],
    ],colWidths=[100*mm,74*mm],style=TableStyle([("BACKGROUND",(0,0),(-1,-1),colors.HexColor("#F2F7FD")),("GRID",(0,0),(-1,-1),.5,colors.HexColor("#D8E2EF")),("PADDING",(0,0),(-1,-1),8),("VALIGN",(0,0),(-1,-1),"TOP")])))
    rows=[["SKU","DESCRIPTION","QTY","PCS/CTN","CTNS","N.W. KG","G.W. KG","CBM","DIMENSIONS CM"]]
    for line in packing.lines.all(): rows.append([escape(line.sku_snapshot),escape(line.description),f"{line.quantity:g}",f"{line.units_per_carton:g}",str(line.carton_count),str(line.net_weight_kg or "-"),str(line.gross_weight_kg or "-"),str(line.volume_cbm or "-"),escape(line.dimensions_cm or "-")])
    story.extend([Spacer(1,6*mm),Table(rows,repeatRows=1,colWidths=[22*mm,45*mm,14*mm,17*mm,12*mm,16*mm,16*mm,13*mm,19*mm],style=TableStyle([("BACKGROUND",(0,0),(-1,0),colors.HexColor("#1769D2")),("TEXTCOLOR",(0,0),(-1,0),colors.white),("FONTNAME",(0,0),(-1,0),"Helvetica-Bold"),("FONTNAME",(0,1),(-1,-1),"Helvetica"),("FONTSIZE",(0,0),(-1,-1),6.6),("GRID",(0,0),(-1,-1),.35,colors.HexColor("#D8E2EF")),("PADDING",(0,0),(-1,-1),4),("VALIGN",(0,0),(-1,-1),"TOP"),("ALIGN",(2,1),(-2,-1),"RIGHT")])),Spacer(1,5*mm)])
    story.append(Table([["TOTAL CARTONS",packing.total_cartons,"TOTAL N.W.",f"{packing.total_net_weight} KG","TOTAL G.W.",f"{packing.total_gross_weight} KG","TOTAL CBM",packing.total_volume]],colWidths=[25*mm,14*mm,23*mm,22*mm,23*mm,22*mm,19*mm,18*mm],style=TableStyle([("BACKGROUND",(0,0),(-1,-1),colors.HexColor("#F2F7FD")),("GRID",(0,0),(-1,-1),.35,colors.HexColor("#D8E2EF")),("FONTNAME",(0,0),(-1,-1),"Helvetica-Bold"),("FONTSIZE",(0,0),(-1,-1),7),("PADDING",(0,0),(-1,-1),5)])))
    if packing.status=="draft": story.extend([Spacer(1,8*mm),Paragraph("DRAFT — actual carton count, weights and volume must be confirmed by the warehouse before finalization.",styles["Normal"])])
    doc=SimpleDocTemplate(buffer,pagesize=A4,leftMargin=18*mm,rightMargin=18*mm,topMargin=15*mm,bottomMargin=18*mm)
    doc.build(story);buffer.seek(0);return buffer


def packing_filename(packing):
    safe=re.sub(r"[^A-Za-z0-9_-]+","-",packing.customer_name_snapshot).strip("-") or "CUSTOMER"
    return f"SIGLOW_PACKING_{packing.number}_{safe}.pdf"
