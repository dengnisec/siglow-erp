from django.db import migrations


TEMPLATES = {
    "quotation": {
        "zh": ("报价单", "报价单 {{document_number}}", "您好 {{customer_name}}：\n\n请查收报价单 {{document_number}}。如有任何问题，请与我们联系。\n\nSIGLOW"),
        "en": ("Quotation", "Quotation {{document_number}}", "Dear {{customer_name}},\n\nPlease find quotation {{document_number}} attached. Please contact us if you have any questions.\n\nSIGLOW"),
        "it": ("Offerta", "Offerta {{document_number}}", "Gentile {{customer_name}},\n\nin allegato trova l'offerta {{document_number}}. Restiamo a disposizione per qualsiasi chiarimento.\n\nSIGLOW"),
    },
    "sales_contract": {
        "zh": ("销售合同", "销售合同 {{document_number}}", "您好 {{customer_name}}：\n\n请查收销售合同 {{document_number}}。\n\nSIGLOW"),
        "en": ("Sales contract", "Sales contract {{document_number}}", "Dear {{customer_name}},\n\nPlease find sales contract {{document_number}} attached.\n\nSIGLOW"),
        "it": ("Contratto di vendita", "Contratto di vendita {{document_number}}", "Gentile {{customer_name}},\n\nin allegato trova il contratto di vendita {{document_number}}.\n\nSIGLOW"),
    },
    "sales_invoice": {
        "zh": ("销售发票", "销售发票 {{document_number}}", "您好 {{customer_name}}：\n\n请查收销售发票 {{document_number}}。\n\nSIGLOW"),
        "en": ("Sales invoice", "Invoice {{document_number}}", "Dear {{customer_name}},\n\nPlease find invoice {{document_number}} attached.\n\nSIGLOW"),
        "it": ("Fattura", "Fattura {{document_number}}", "Gentile {{customer_name}},\n\nin allegato trova la fattura {{document_number}}.\n\nSIGLOW"),
    },
    "purchase_order": {
        "zh": ("采购订单", "采购订单 {{document_number}}", "您好：\n\n请查收采购订单 {{document_number}}，并确认交期与数量。\n\nSIGLOW"),
        "en": ("Purchase order", "Purchase order {{document_number}}", "Dear supplier,\n\nPlease find purchase order {{document_number}} attached and confirm quantities and delivery date.\n\nSIGLOW"),
        "it": ("Ordine di acquisto", "Ordine di acquisto {{document_number}}", "Gentile fornitore,\n\nin allegato trova l'ordine di acquisto {{document_number}}. La preghiamo di confermare quantità e data di consegna.\n\nSIGLOW"),
    },
    "delivery_note": {
        "zh": ("发货通知", "发货通知 {{document_number}}", "您好 {{customer_name}}：\n\n订单已经发货，请查收发货单 {{document_number}}。\n\nSIGLOW"),
        "en": ("Shipping notice", "Shipping notice {{document_number}}", "Dear {{customer_name}},\n\nyour order has been shipped. Please find delivery note {{document_number}} attached.\n\nSIGLOW"),
        "it": ("Avviso di spedizione", "Avviso di spedizione {{document_number}}", "Gentile {{customer_name}},\n\nil suo ordine è stato spedito. In allegato trova il DDT {{document_number}}.\n\nSIGLOW"),
    },
    "customer_statement": {
        "zh": ("客户对账单", "客户对账单 {{document_number}}", "您好 {{customer_name}}：\n\n请查收客户对账单 {{document_number}}，如有差异请及时反馈。\n\nSIGLOW"),
        "en": ("Customer statement", "Customer statement {{document_number}}", "Dear {{customer_name}},\n\nPlease find customer statement {{document_number}} attached. Please advise us of any discrepancy.\n\nSIGLOW"),
        "it": ("Estratto conto cliente", "Estratto conto {{document_number}}", "Gentile {{customer_name}},\n\nin allegato trova l'estratto conto {{document_number}}. La preghiamo di segnalarci eventuali differenze.\n\nSIGLOW"),
    },
}


def seed_templates(apps, schema_editor):
    EmailTemplate = apps.get_model("integrations", "EmailTemplate")
    for entity_type, languages in TEMPLATES.items():
        for language, (name, subject, body) in languages.items():
            EmailTemplate.objects.update_or_create(
                code=f"{entity_type}_{language}",
                defaults={
                    "name": name,
                    "entity_type": entity_type,
                    "language": language,
                    "subject_template": subject,
                    "body_template": body,
                    "default_attachments": [],
                    "active": True,
                },
            )


def remove_templates(apps, schema_editor):
    EmailTemplate = apps.get_model("integrations", "EmailTemplate")
    codes = [f"{entity_type}_{language}" for entity_type, values in TEMPLATES.items() for language in values]
    EmailTemplate.objects.filter(code__in=codes).delete()


class Migration(migrations.Migration):
    dependencies = [("integrations", "0004_emailtemplate_outboundemail")]
    operations = [migrations.RunPython(seed_templates, remove_templates)]
