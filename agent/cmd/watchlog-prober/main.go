// SPDX-License-Identifier: AGPL-3.0-only

// Command watchlog-prober is WatchLog Cloud's uptime prober (ADR-290): it fetches the Cloud
// monitors from the backend's ingest API with its own token, checks each one from this
// network under the Cloud rules (public addresses only, after every lookup and redirect,
// connecting only to the address it checked; refused ports; WatchLog's own addresses), and
// posts the results back. It listens on nothing. Production runs it in its own container on
// its own network, which the host's firewall lets reach the internet and nothing of the
// server (docs/security.md).
//
// Two commands run once instead and never talk to the backend (commands.go):
// "watchlog-prober check TARGET" runs one check under these rules, and
// "watchlog-prober selftest" shows, with no network, that the rules refuse internal targets.
//
// Environment:
//
//	WATCHLOG_PROBER_URL              the ingest address, like https://ingest.watchlog.io
//	WATCHLOG_PROBER_TOKEN(_FILE)     the prober's token (the backend's WATCHLOG_PROBER_TOKEN)
//	WATCHLOG_PROBER_DENY             WatchLog's own addresses, CIDRs, never checked
//	WATCHLOG_PROBER_RESOLVERS        public DNS servers, ip:port (1.1.1.1, 8.8.8.8, 9.9.9.9)
//	WATCHLOG_PROBER_REFERENCES       ip:port the prober connects to, to know its network works
//	WATCHLOG_PROBER_PARALLEL         checks at once (64)
//	WATCHLOG_PROBER_HOST_PER_MINUTE  checks a minute to one host, all orgs together (60)
//	WATCHLOG_PROBER_HOST_BURST       of which at once (10)
package main

import (
	"context"
	"fmt"
	"log/slog"
	"os"
	"os/signal"
	"syscall"

	"github.com/watchlog-light/watchlog/agent/internal/uptime"
	"github.com/watchlog-light/watchlog/agent/internal/version"
)

func main() {
	if len(os.Args) > 1 && (os.Args[1] == "--version" || os.Args[1] == "version") {
		fmt.Println("watchlog-prober", version.Version, version.Commit)
		return
	}
	if code, ok := runCommand(os.Args[1:], os.Getenv, os.Stdout); ok {
		os.Exit(code)
	}
	log := slog.New(slog.NewJSONHandler(os.Stdout, nil))
	cfg, err := loadConfig(os.LookupEnv, os.ReadFile)
	if err != nil {
		log.Error("watchlog-prober cannot start: " + err.Error())
		os.Exit(2)
	}
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	p := newProber(cfg, &uptime.Policy{Refused: cfg.deny}, log)
	log.Info("watchlog-prober started",
		"version", version.Version,
		"backend", cfg.url,
		"resolvers", cfg.resolvers,
		"deny", len(cfg.deny),
		"parallel", cfg.parallel,
		"host_per_minute", cfg.perMinute,
		"user_agent", uptime.DefaultUserAgent())
	p.run(ctx)
	log.Info("watchlog-prober stopped")
}
