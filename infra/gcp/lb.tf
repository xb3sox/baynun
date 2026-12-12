# Regional external Application Load Balancer in front of the web service.
# Regional (not global) so TLS terminates in me-central2 too; the managed
# certificate is issued once the DNS records in the outputs exist.

resource "google_compute_address" "web" {
  name         = "${local.name}-web"
  region       = var.region
  address_type = "EXTERNAL"
  network_tier = var.lb_network_tier

  depends_on = [google_project_service.apis]
}

resource "google_certificate_manager_dns_authorization" "web" {
  name     = "${local.name}-web"
  location = var.region
  domain   = var.domain
  type     = "PER_PROJECT_RECORD"

  depends_on = [google_project_service.apis]
}

resource "google_certificate_manager_certificate" "web" {
  name     = "${local.name}-web"
  location = var.region

  managed {
    domains            = [var.domain]
    dns_authorizations = [google_certificate_manager_dns_authorization.web.id]
  }
}

resource "google_compute_region_network_endpoint_group" "web" {
  count = var.services_enabled ? 1 : 0

  name                  = "${local.name}-web"
  region                = var.region
  network_endpoint_type = "SERVERLESS"

  cloud_run {
    service = google_cloud_run_v2_service.web[0].name
  }
}

resource "google_compute_region_backend_service" "web" {
  count = var.services_enabled ? 1 : 0

  name                  = "${local.name}-web"
  region                = var.region
  protocol              = "HTTPS"
  load_balancing_scheme = "EXTERNAL_MANAGED"

  backend {
    group           = google_compute_region_network_endpoint_group.web[0].id
    balancing_mode  = "UTILIZATION"
    capacity_scaler = 1.0
  }

  log_config {
    enable      = true
    sample_rate = 1.0
  }
}

resource "google_compute_region_url_map" "web" {
  count = var.services_enabled ? 1 : 0

  name            = "${local.name}-web"
  region          = var.region
  default_service = google_compute_region_backend_service.web[0].id
}

resource "google_compute_region_target_https_proxy" "web" {
  count = var.services_enabled ? 1 : 0

  name                             = "${local.name}-web"
  region                           = var.region
  url_map                          = google_compute_region_url_map.web[0].id
  certificate_manager_certificates = [google_certificate_manager_certificate.web.id]
}

resource "google_compute_forwarding_rule" "web_https" {
  count = var.services_enabled ? 1 : 0

  name                  = "${local.name}-web-https"
  region                = var.region
  load_balancing_scheme = "EXTERNAL_MANAGED"
  ip_protocol           = "TCP"
  port_range            = "443"
  ip_address            = google_compute_address.web.id
  network               = google_compute_network.vpc.id
  network_tier          = var.lb_network_tier
  target                = google_compute_region_target_https_proxy.web[0].id

  depends_on = [google_compute_subnetwork.proxy_only]
}

# Plain HTTP only redirects to HTTPS.
resource "google_compute_region_url_map" "web_redirect" {
  count = var.services_enabled ? 1 : 0

  name   = "${local.name}-web-redirect"
  region = var.region

  default_url_redirect {
    https_redirect         = true
    strip_query            = false
    redirect_response_code = "MOVED_PERMANENTLY_DEFAULT"
  }
}

resource "google_compute_region_target_http_proxy" "web_redirect" {
  count = var.services_enabled ? 1 : 0

  name    = "${local.name}-web-redirect"
  region  = var.region
  url_map = google_compute_region_url_map.web_redirect[0].id
}

resource "google_compute_forwarding_rule" "web_http" {
  count = var.services_enabled ? 1 : 0

  name                  = "${local.name}-web-http"
  region                = var.region
  load_balancing_scheme = "EXTERNAL_MANAGED"
  ip_protocol           = "TCP"
  port_range            = "80"
  ip_address            = google_compute_address.web.id
  network               = google_compute_network.vpc.id
  network_tier          = var.lb_network_tier
  target                = google_compute_region_target_http_proxy.web_redirect[0].id

  depends_on = [google_compute_subnetwork.proxy_only]
}
