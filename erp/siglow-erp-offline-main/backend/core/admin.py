from django.contrib import admin
from .models import ActionPlan, AuditEvent, BusinessGoal, CustomReport, CustomReportRun, GoalStage, TaskProgressReport

admin.site.register([AuditEvent, BusinessGoal, GoalStage, ActionPlan, TaskProgressReport, CustomReport, CustomReportRun])
