// SPDX-License-Identifier: AGPL-3.0-only

package nginxlog

import "strings"

// User-agent classes (ADR-251): the user agent is read to pick one of these and is never
// kept. Crawlers are named from a fixed list, from the user agent alone (not verified).
const (
	UABrowser    = "browser"
	UAMobileApp  = "mobile_app"
	UACrawler    = "crawler"
	UAScript     = "script"
	UAMonitoring = "monitoring"
	UAEmpty      = "empty"
)

var crawlers = []struct{ needle, name string }{
	{"googlebot", "Googlebot"}, {"bingbot", "Bingbot"}, {"yandexbot", "YandexBot"},
	{"baiduspider", "Baiduspider"}, {"duckduckbot", "DuckDuckBot"}, {"applebot", "Applebot"},
	{"gptbot", "GPTBot"}, {"claudebot", "ClaudeBot"}, {"ccbot", "CCBot"},
	{"perplexitybot", "PerplexityBot"}, {"ahrefsbot", "AhrefsBot"}, {"semrushbot", "SemrushBot"},
	{"mj12bot", "MJ12bot"}, {"dotbot", "DotBot"}, {"petalbot", "PetalBot"},
	{"facebookexternalhit", "facebookexternalhit"}, {"twitterbot", "Twitterbot"},
	{"linkedinbot", "LinkedInBot"}, {"slackbot", "Slackbot"}, {"bytespider", "Bytespider"},
	{"amazonbot", "Amazonbot"}, {"seznambot", "SeznamBot"},
}

var monitors = []string{"kube-probe", "elb-healthchecker", "googlehc", "uptimerobot", "pingdom",
	"statuscake", "datadog", "newrelicpinger", "site24x7", "blackbox-exporter", "prometheus",
	"zabbix", "nagios", "check_http", "consul health", "watchlog", "betteruptime", "healthcheck"}

var scripts = []string{"curl/", "wget/", "python-requests", "python-urllib", "aiohttp", "httpx",
	"go-http-client", "okhttp", "java/", "apache-httpclient", "axios", "node-fetch", "undici",
	"libwww-perl", "ruby", "php/", "guzzlehttp", "postmanruntime", "insomnia", "httpie",
	"zgrab", "masscan", "nmap", "nikto", "sqlmap", "nuclei", "scrapy", "headlesschrome",
	"reqwest", "dart:io", "rest-client", "faraday"}

// Classify returns the class and, for crawlers, the crawler's name.
func Classify(ua string) (class, name string) {
	if ua == "" || ua == "-" {
		return UAEmpty, ""
	}
	l := strings.ToLower(ua)
	for _, c := range crawlers {
		if strings.Contains(l, c.needle) {
			return UACrawler, c.name
		}
	}
	for _, m := range monitors {
		if strings.Contains(l, m) {
			return UAMonitoring, ""
		}
	}
	// Mobile apps: an app's own name with CFNetwork/Darwin (iOS) or Dalvik (Android);
	// okhttp alone is a library, often an Android app's, kept as a script.
	if strings.Contains(l, "cfnetwork") || strings.Contains(l, "dalvik/") ||
		(strings.Contains(l, "(iphone") || strings.Contains(l, "(ipad")) && !strings.HasPrefix(l, "mozilla/") {
		return UAMobileApp, ""
	}
	for _, s := range scripts {
		if strings.Contains(l, s) {
			return UAScript, ""
		}
	}
	if strings.Contains(l, "bot") || strings.Contains(l, "spider") || strings.Contains(l, "crawler") {
		return UACrawler, "other"
	}
	if strings.HasPrefix(l, "mozilla/") || strings.HasPrefix(l, "opera/") {
		return UABrowser, ""
	}
	return UAScript, ""
}
