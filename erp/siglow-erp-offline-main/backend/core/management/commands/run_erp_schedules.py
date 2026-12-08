from datetime import timedelta

from django.core.management.base import BaseCommand
from django.db import transaction
from django.utils import timezone

from inventory.models import CycleCountSchedule, InventoryCount
from inventory.services import release_expired_reservations
from core.models import CustomReport
from core.reporting import execute_report
from core.alert_scheduler import refresh_scheduled_operational_alerts
from finance.fixed_asset_depreciation import generate_asset_depreciation
from finance.models import FixedAsset


class Command(BaseCommand):
    help = "Run internal ERP schedules without calling external connectors."

    @transaction.atomic
    def handle(self, *args, **options):
        today = timezone.localdate()
        released = release_expired_reservations(now=timezone.now())
        self.stdout.write(self.style.SUCCESS(f"Released {released} expired inventory reservation(s)."))
        alerts = refresh_scheduled_operational_alerts(today=today)
        self.stdout.write(self.style.SUCCESS(
            f"Refreshed operational alerts ({alerts['created']} created, {alerts['open']} open)."
        ))
        created = 0
        schedules = CycleCountSchedule.objects.select_for_update(of=("self",)).filter(
            active=True, auto_create=True, next_count_date__lte=today,
        ).select_related("location", "zone", "storage_bin", "category")
        for schedule in schedules:
            number = f"CC-{today:%Y%m%d}-{schedule.pk:04d}"
            _, was_created = InventoryCount.objects.get_or_create(
                number=number,
                defaults={
                    "location": schedule.location,
                    "zone": schedule.zone,
                    "storage_bin": schedule.storage_bin,
                    "category": schedule.category,
                    "blind_count": schedule.blind_count,
                    "workload_limit": schedule.max_lines_per_task,
                    "notes": f"周期盘点计划：{schedule.name}\n{schedule.notes}".strip(),
                },
            )
            if was_created:
                created += 1
                schedule.last_generated_date = today
                schedule.next_count_date = today + timedelta(days=schedule.frequency_days)
                schedule.save(update_fields=["last_generated_date", "next_count_date", "updated_at"])
        self.stdout.write(self.style.SUCCESS(f"Created {created} cycle count task(s)."))
        report_count = 0
        for report in CustomReport.objects.filter(
            active=True, frequency__in=["daily", "weekly", "monthly"], next_run_at__lte=timezone.now()
        ):
            execute_report(report, actor=None, queue_email=True)
            report_count += 1
        self.stdout.write(self.style.SUCCESS(f"Executed {report_count} scheduled report(s)."))
        depreciation_count = 0
        for asset in FixedAsset.objects.filter(
            approval_status=FixedAsset.ApprovalStatus.APPROVED,
        ).exclude(status=FixedAsset.Status.DISPOSED):
            depreciation_count += len(generate_asset_depreciation(asset, today))
        self.stdout.write(self.style.SUCCESS(
            f"Created {depreciation_count} scheduled fixed-asset depreciation draft(s); "
            "finance approval and posting remain required."
        ))
