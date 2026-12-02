// SPDX-License-Identifier: AGPL-3.0-only

// Package nginxlog turns Nginx's access and error logs into metrics on the machine that
// runs Nginx (ADR-251). Lines are read, parsed and counted here; no line, query string,
// cookie, header or body ever leaves the agent, and nothing is kept but counters, sums
// and bounded top lists. It also reads Nginx's configuration (servers only: never a
// private key) and its processes.
package nginxlog

import "time"

// Record is one access-log line as far as WatchLog needs it. Strings point into the
// line being parsed; the aggregator copies only what it keeps (and only after reducing
// it: a URL pattern, a site, an address).
type Record struct {
	Time   time.Time
	Addr   string
	Method string
	// Path is the request target without its query string (cut before anything else).
	Path   string
	Proto  string
	Status int

	BytesOut    int64
	HasBytesOut bool
	BytesIn     int64
	HasBytesIn  bool
	ReqTime     float64
	HasReqTime  bool

	// Upstream tries, in order ($upstream_addr, $upstream_status and the three timings).
	Tries []Try
	// HasUpstream: the format has $upstream_addr (a request without one was answered by
	// Nginx itself, a static file or a return).
	Cache     string
	Site      string
	Host      string
	Scheme    string
	TLSProto  string
	TLSCipher string
	// UA is only classified (useragent.go), never kept.
	UA string
	// Upstream is the upstream's name: $proxy_host, or ingress-nginx's
	// $proxy_upstream_name.
	Upstream string

	// Traefik (1.7): the router that matched, the attempts the retry middleware made, the
	// entrypoint, and whether Traefik answered itself (no server up, a rate limit, no
	// route: no origin status).
	Router   string
	Retries  int
	Entry    string
	NoOrigin bool
}

// Try is one attempt at an upstream server. Times are -1 when Nginx logged "-".
type Try struct {
	Addr     string
	Status   int
	Connect  float64
	Header   float64
	Response float64
}

// Has says which fields a format carries, for the Connection tab.
type Has struct {
	RequestTime   bool `json:"request_time"`
	UpstreamTimes bool `json:"upstream_times"`
	UpstreamAddr  bool `json:"upstream_addr"`
	CacheStatus   bool `json:"cache_status"`
	ServerName    bool `json:"server_name"`
	RequestLength bool `json:"request_length"`
	TLS           bool `json:"ssl_protocol"`
	Scheme        bool `json:"scheme"`
	ProxyHost     bool `json:"proxy_host"`
	Time          bool `json:"time"`
	// Traefik: the router, the retries and the request's host.
	Router  bool `json:"router"`
	Retries bool `json:"retries"`
	Host    bool `json:"host"`
}

func (r *Record) reset() {
	tries := r.Tries[:0]
	*r = Record{Tries: tries}
}
