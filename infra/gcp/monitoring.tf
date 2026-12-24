# Cloud Monitoring: uptime checks, alert policies and where alerts go
# (go-live gates G9 and G10, docs/runbooks/go-live.md). Test a channel with
# README.md "Alerts".

locals {
  alerts_on = var.services_enabled

  alert_channels = concat(
    [for c in google_monitoring_notification_channel.email : c.id],
    [for c in google_monitoring_notification_channel.sms : c.id],
  )

  db_resource = "resource.type = \"cloudsql_database\" AND resource.labels.database_id = \"${var.project_id}:${google_sql_database_instance.db.name}\""

  uptime_paths = local.alerts_on ? {
    health = "/api/health"
    ready  = "/api/ready"
  } : {}

  # Error lines of apps/worker/src (docs/runbooks/go-live.md, Worker).
  worker_error_lines = [
    "Billing reconciliation failed",
    "Billing reconciliation unavailable",
    "WhatsApp outbox sweep failed",
    "Baynun worker loop crashed",
    "Unhandled promise rejection in worker",
    "Worker loop stuck; heartbeat withheld",
  ]
  worker_error_match = join(" OR ", [for l in local.worker_error_lines : "\"${l}\""])
  worker_logs        = "resource.type = \"cloud_run_worker_pool\" AND resource.labels.worker_pool_name = \"${local.name}-worker\""
}

# ---------------------------------------------------------------------------
# Notification channels (addresses come from <environment>.tfvars, never committed).

resource "google_monitoring_notification_channel" "email" {
  for_each = toset(var.alert_emails)

  display_name = "${local.name} email ${each.key}"
  type         = "email"
  labels = {
    email_address = each.key
  }

  depends_on = [google_project_service.apis]
}

resource "google_monitoring_notification_channel" "sms" {
  for_each = toset(var.alert_sms)

  display_name = "${local.name} sms ${each.key}"
  type         = "sms"
  labels = {
    number = each.key
  }

  depends_on = [google_project_service.apis]
}

# ---------------------------------------------------------------------------
# G9: uptime checks on /api/health (liveness) and /api/ready (database).

resource "google_monitoring_uptime_check_config" "web" {
  for_each = local.uptime_paths

  display_name = "${local.name} ${each.value}"
  period       = "60s"
  timeout      = "10s"

  http_check {
    path           = each.value
    port           = 443
    use_ssl        = true
    validate_ssl   = true
    request_method = "GET"
  }

  content_matchers {
    content = "\"status\":\"ok\""
    matcher = "CONTAINS_STRING"
  }

  monitored_resource {
    type = "uptime_url"
    labels = {
      project_id = var.project_id
      host       = var.domain
    }
  }

  depends_on = [google_project_service.apis]
}

resource "google_monitoring_alert_policy" "uptime" {
  for_each = local.uptime_paths

  display_name          = "${local.name} ${each.value} down"
  combiner              = "OR"
  notification_channels = local.alert_channels

  conditions {
    display_name = "${each.value} failing for 2 consecutive checks"

    condition_threshold {
      filter          = "metric.type = \"monitoring.googleapis.com/uptime_check/check_passed\" AND resource.type = \"uptime_url\" AND metric.labels.check_id = \"${google_monitoring_uptime_check_config.web[each.key].uptime_check_id}\""
      comparison      = "COMPARISON_GT"
      threshold_value = 1
      duration        = "120s"

      aggregations {
        alignment_period     = "60s"
        per_series_aligner   = "ALIGN_NEXT_OLDER"
        cross_series_reducer = "REDUCE_COUNT_FALSE"
        group_by_fields      = ["resource.label.host"]
      }

      trigger {
        count = 1
      }
    }
  }

  documentation {
    content = "GET https://${var.domain}${each.value} fails from more than one checker region for 2 minutes. Runbook: docs/runbooks/go-live.md (Uptime alerts)."
  }
}

# ---------------------------------------------------------------------------
# Web: share of 5xx answers at the load balancer.

resource "google_monitoring_alert_policy" "web_5xx" {
  count = local.alerts_on ? 1 : 0

  display_name          = "${local.name} web 5xx above 1%"
  combiner              = "OR"
  notification_channels = local.alert_channels

  conditions {
    display_name = "5xx ratio above 1% for 5 min"

    condition_threshold {
      filter             = "metric.type = \"loadbalancing.googleapis.com/https/external/regional/request_count\" AND resource.type = \"http_external_regional_lb_rule\" AND resource.labels.forwarding_rule_name = \"${google_compute_forwarding_rule.web_https[0].name}\" AND metric.labels.response_code_class = 500"
      denominator_filter = "metric.type = \"loadbalancing.googleapis.com/https/external/regional/request_count\" AND resource.type = \"http_external_regional_lb_rule\" AND resource.labels.forwarding_rule_name = \"${google_compute_forwarding_rule.web_https[0].name}\""
      comparison         = "COMPARISON_GT"
      threshold_value    = 0.01
      duration           = "300s"

      aggregations {
        alignment_period     = "60s"
        per_series_aligner   = "ALIGN_RATE"
        cross_series_reducer = "REDUCE_SUM"
      }

      denominator_aggregations {
        alignment_period     = "60s"
        per_series_aligner   = "ALIGN_RATE"
        cross_series_reducer = "REDUCE_SUM"
      }
    }
  }

  documentation {
    content = "More than 1% of requests to ${var.domain} answered 5xx for 5 minutes. Check the web service logs and the last deploy (docs/runbooks/deploy.md)."
  }
}

# ---------------------------------------------------------------------------
# Cloud SQL: CPU, disk and connections.

resource "google_monitoring_alert_policy" "db" {
  for_each = {
    cpu = {
      title     = "CPU above 80% for 10 min"
      metric    = "cloudsql.googleapis.com/database/cpu/utilization"
      threshold = 0.8
      duration  = "600s"
    }
    disk = {
      title     = "disk above 80% for 10 min"
      metric    = "cloudsql.googleapis.com/database/disk/utilization"
      threshold = 0.8
      duration  = "600s"
    }
    connections = {
      title     = "connections above 80% of max_connections"
      metric    = "cloudsql.googleapis.com/database/postgresql/num_backends"
      threshold = floor(var.db_max_connections * 0.8)
      duration  = "300s"
    }
  }

  display_name          = "${local.name} database ${each.value.title}"
  combiner              = "OR"
  notification_channels = local.alert_channels

  conditions {
    display_name = each.value.title

    condition_threshold {
      filter          = "metric.type = \"${each.value.metric}\" AND ${local.db_resource}"
      comparison      = "COMPARISON_GT"
      threshold_value = each.value.threshold
      duration        = each.value.duration

      aggregations {
        alignment_period     = "60s"
        per_series_aligner   = "ALIGN_MEAN"
        cross_series_reducer = "REDUCE_SUM"
        group_by_fields      = ["resource.label.database_id"]
      }
    }
  }

  documentation {
    content = "Cloud SQL ${google_sql_database_instance.db.name}: ${each.value.title}."
  }

  depends_on = [google_project_service.apis]
}

# ---------------------------------------------------------------------------
# G10: worker error lines and heartbeat. Cloud Run worker pools publish no
# restart or health metric to alert on, so liveness is the heartbeat log line
# (#700) going missing.

resource "google_logging_metric" "worker_errors" {
  count = local.alerts_on ? 1 : 0

  name        = "${local.name}-worker-errors"
  description = "Worker error lines (docs/runbooks/go-live.md, Worker)."
  filter      = "${local.worker_logs} AND (textPayload:(${local.worker_error_match}) OR jsonPayload.message:(${local.worker_error_match}))"

  metric_descriptor {
    metric_kind = "DELTA"
    value_type  = "INT64"
  }
}

resource "google_logging_metric" "worker_heartbeat" {
  count = local.alerts_on ? 1 : 0

  name        = "${local.name}-worker-heartbeat"
  description = "Worker heartbeat lines, written at most every 5 min while the loop runs (#700)."
  filter      = "${local.worker_logs} AND (textPayload:\"Worker heartbeat\" OR jsonPayload.message:\"Worker heartbeat\")"

  metric_descriptor {
    metric_kind = "DELTA"
    value_type  = "INT64"
  }
}

resource "google_monitoring_alert_policy" "worker_errors" {
  count = local.alerts_on ? 1 : 0

  display_name          = "${local.name} worker error"
  combiner              = "OR"
  notification_channels = local.alert_channels

  conditions {
    display_name = "any worker error line"

    condition_threshold {
      filter          = "metric.type = \"logging.googleapis.com/user/${google_logging_metric.worker_errors[0].name}\" AND resource.type = \"cloud_run_worker_pool\""
      comparison      = "COMPARISON_GT"
      threshold_value = 0
      duration        = "0s"

      aggregations {
        alignment_period     = "60s"
        per_series_aligner   = "ALIGN_SUM"
        cross_series_reducer = "REDUCE_SUM"
      }
    }
  }

  documentation {
    content = "The worker logged one of: ${join(", ", local.worker_error_lines)}. Logs: `gcloud logging read '${local.worker_logs}' --limit 50`."
  }
}

resource "google_monitoring_alert_policy" "worker_heartbeat" {
  count = local.alerts_on && var.worker_heartbeat_alert ? 1 : 0

  display_name          = "${local.name} worker heartbeat missing"
  combiner              = "OR"
  notification_channels = local.alert_channels

  conditions {
    display_name = "no worker heartbeat for 15 min"

    condition_absent {
      filter   = "metric.type = \"logging.googleapis.com/user/${google_logging_metric.worker_heartbeat[0].name}\" AND resource.type = \"cloud_run_worker_pool\""
      duration = "900s"

      aggregations {
        alignment_period     = "300s"
        per_series_aligner   = "ALIGN_SUM"
        cross_series_reducer = "REDUCE_SUM"
      }
    }
  }

  documentation {
    content = "The worker wrote no `Worker heartbeat` line for 15 minutes: it is stopped, stuck or crash-looping. Runbook: docs/runbooks/go-live.md (Worker)."
  }
}
