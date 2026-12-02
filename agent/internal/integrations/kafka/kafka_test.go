// SPDX-License-Identifier: AGPL-3.0-only

package kafka

import (
	"context"
	"net"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/twmb/franz-go/pkg/kadm"
	"github.com/twmb/franz-go/pkg/kerr"
	"github.com/twmb/franz-go/pkg/kmsg"

	"github.com/watchlog-light/watchlog/agent/internal/integrations"
	"github.com/watchlog-light/watchlog/agent/internal/metrics"
)

// fake answers as apache/kafka-native 4.1.1 did on the e2e VM (single KRaft node,
// Compose, advertised kafka:9092), recorded with kadm and reshaped here: kfake is a
// separate module, so the admin client sits behind an interface instead (ADR-166).
type fake struct {
	meta      kadm.Metadata
	ends      kadm.ListedOffsets
	groups    kadm.ListedGroups
	lags      kadm.DescribedGroupLags
	dirs      kadm.DescribedAllLogDirs
	cfgs      kadm.ResourceConfigs
	groupsErr error
	dirsErr   error
	down      map[string]bool
}

func (f *fake) Metadata(context.Context) (kadm.Metadata, error) { return f.meta, nil }
func (f *fake) ListEndOffsets(context.Context, ...string) (kadm.ListedOffsets, error) {
	return f.ends, nil
}
func (f *fake) ListGroups(context.Context) (kadm.ListedGroups, error) {
	return f.groups, f.groupsErr
}
func (f *fake) Lag(context.Context, ...string) (kadm.DescribedGroupLags, error) { return f.lags, nil }
func (f *fake) LogDirs(context.Context) (kadm.DescribedAllLogDirs, error)       { return f.dirs, f.dirsErr }
func (f *fake) TopicConfigs(context.Context, ...string) (kadm.ResourceConfigs, error) {
	return f.cfgs, nil
}
func (f *fake) Quorum(context.Context) (*kmsg.DescribeQuorumResponse, error) {
	r := kmsg.NewPtrDescribeQuorumResponse()
	t := kmsg.NewDescribeQuorumResponseTopic()
	p := kmsg.NewDescribeQuorumResponseTopicPartition()
	p.LeaderID = 1
	p.CurrentVoters = []kmsg.DescribeQuorumResponseTopicPartitionReplicaState{{ReplicaID: 1}}
	t.Partitions = append(t.Partitions, p)
	r.Topics = append(r.Topics, t)
	return r, nil
}
func (f *fake) Version(context.Context) string { return "4.1" }
func (f *fake) Reachable(_ context.Context, host string, _ int32) bool {
	return !f.down[host]
}
func (f *fake) Close() {}

func str(s string) *string { return &s }

func recorded(members int) *fake {
	parts := func(topic string, n int, rf []int32, isr []int32, leader int32) kadm.PartitionDetails {
		out := kadm.PartitionDetails{}
		for i := range n {
			out[int32(i)] = kadm.PartitionDetail{Topic: topic, Partition: int32(i), Leader: leader, Replicas: rf, ISR: isr}
		}
		return out
	}
	f := &fake{
		meta: kadm.Metadata{
			Controller: 1,
			Brokers:    kadm.BrokerDetails{{NodeID: 1, Host: "kafka", Port: 9092}, {NodeID: 2, Host: "kafka-2", Port: 9092, Rack: str("a")}},
			Topics: kadm.TopicDetails{
				"__consumer_offsets": {Topic: "__consumer_offsets", IsInternal: true, Partitions: parts("__consumer_offsets", 50, []int32{1}, []int32{1}, 1)},
				"orders":             {Topic: "orders", Partitions: parts("orders", 3, []int32{1, 2}, []int32{1}, 1)},
				"ledger":             {Topic: "ledger", Partitions: parts("ledger", 2, []int32{3}, []int32{}, -1)},
			},
		},
		ends: kadm.ListedOffsets{
			"orders": {0: {Offset: 0}, 1: {Offset: 0}, 2: {Offset: 1189}},
			"ledger": {0: {Offset: -1, Err: kerr.LeaderNotAvailable}},
		},
		groups: kadm.ListedGroups{"audit": {Group: "audit", ProtocolType: "consumer", State: "Stable"}},
		dirs: kadm.DescribedAllLogDirs{1: {"/tmp/kafka-logs": {Broker: 1, Dir: "/tmp/kafka-logs", Topics: kadm.DescribedLogDirTopics{
			"orders":             {2: {Broker: 1, Topic: "orders", Partition: 2, Size: 95_000}},
			"__consumer_offsets": {0: {Broker: 1, Topic: "__consumer_offsets", Partition: 0, Size: 1_000}},
		}}}},
		cfgs: kadm.ResourceConfigs{{Name: "orders", Configs: []kadm.Config{
			{Key: "retention.ms", Value: str("604800000")}, {Key: "retention.bytes", Value: str("-1")},
		}}},
	}
	f.setGroup("Stable", members, 15)
	return f
}

func (f *fake) setGroup(state string, members int, lag int64) {
	var ms []kadm.DescribedGroupMember
	for range members {
		ms = append(ms, kadm.DescribedGroupMember{MemberID: "kmeasure-consume-b65d718f", ClientID: "kmeasure-consume", ClientHost: "/172.24.0.4"})
	}
	var m *kadm.DescribedGroupMember
	if len(ms) > 0 {
		m = &ms[0]
	}
	f.groups["audit"] = kadm.ListedGroup{Group: "audit", State: state}
	f.lags = kadm.DescribedGroupLags{"audit": {Group: "audit", State: state, Members: ms, Lag: kadm.GroupLag{
		"orders": {
			0: {Member: m, Topic: "orders", Partition: 0, Commit: kadm.Offset{At: -1}, Lag: 0},
			1: {Member: m, Topic: "orders", Partition: 1, Commit: kadm.Offset{At: -1}, Lag: 0},
			2: {Member: m, Topic: "orders", Partition: 2, Commit: kadm.Offset{At: 1174}, Lag: lag},
		},
	}}}
}

func value(t *testing.T, out []metrics.Sample, name string, pairs ...string) float64 {
	t.Helper()
	for _, s := range out {
		if s.Name != name {
			continue
		}
		ok := true
		for i := 0; i+1 < len(pairs); i += 2 {
			found := false
			for _, l := range s.Labels {
				if l.Name == pairs[i] && l.Value == pairs[i+1] {
					found = true
				}
			}
			ok = ok && found
		}
		if ok {
			return s.Value
		}
	}
	t.Fatalf("no %s %v", name, pairs)
	return 0
}

func has(out []metrics.Sample, name string) bool {
	for _, s := range out {
		if s.Name == name {
			return true
		}
	}
	return false
}

func target() integrations.Target {
	return integrations.Target{ID: "svc1", Type: "kafka", Members: []integrations.Member{{Name: "kafka-e2e-kafka-1", Address: "127.0.0.1:1"}}}
}

func TestScrapeRecorded(t *testing.T) {
	f := recorded(1)
	f.down = map[string]bool{"kafka-2": true}
	now := time.Unix(1_794_535_000, 0)
	k := New()
	k.Ports = nil
	k.Now = func() time.Time { return now }
	k.Connect = func(context.Context, integrations.Target) (Admin, error) { return f, nil }
	res := k.Scrape(context.Background(), target(), true)
	if res.State != integrations.StateOK || res.ServiceVersion != "4.1" {
		t.Fatalf("state %q %q version %q", res.State, res.Error, res.ServiceVersion)
	}
	out := res.Samples
	checks := []struct {
		name  string
		want  float64
		pairs []string
	}{
		{"watchlog_kafka_brokers", 2, nil},
		{"watchlog_kafka_brokers_up", 1, nil},
		{"watchlog_kafka_broker_up", 0, []string{"broker", "2"}},
		{"watchlog_kafka_controller", 1, []string{"broker", "1"}},
		{"watchlog_kafka_partitions", 55, nil},
		{"watchlog_kafka_partitions_offline", 2, nil},
		{"watchlog_kafka_partitions_under_replicated", 3, nil},
		{"watchlog_kafka_topics", 2, nil},
		{"watchlog_kafka_topic_end_offset", 1189, []string{"topic", "orders"}},
		{"watchlog_kafka_topic_replication_factor", 2, []string{"topic", "orders"}},
		{"watchlog_kafka_topic_offline_partitions", 2, []string{"topic", "ledger"}},
		{"watchlog_kafka_broker_leaders", 53, []string{"broker", "1"}},
		{"watchlog_kafka_broker_partitions", 3, []string{"broker", "2"}},
		{"watchlog_kafka_groups", 1, nil},
		{"watchlog_kafka_group_members", 1, []string{"group", "audit"}},
		{"watchlog_kafka_group_state", 1, []string{"group", "audit", "state", "Stable"}},
		{"watchlog_kafka_group_lag", 15, []string{"group", "audit", "topic", "orders"}},
		{"watchlog_kafka_group_committed_offset", 1174, []string{"group", "audit", "topic", "orders"}},
		{"watchlog_kafka_topic_size_bytes", 95_000, []string{"topic", "orders"}},
		{"watchlog_kafka_broker_log_bytes", 96_000, []string{"broker", "1"}},
		{"watchlog_kafka_topic_retention_seconds", 604_800, []string{"topic", "orders"}},
		{"watchlog_kafka_topic_retention_bytes", -1, []string{"topic", "orders"}},
	}
	for _, c := range checks {
		if got := value(t, out, c.name, c.pairs...); got != c.want {
			t.Errorf("%s %v = %v, want %v", c.name, c.pairs, got, c.want)
		}
	}
	// Internal topics are left out of the topic series; a topic with no end offset has none.
	for _, s := range out {
		for _, l := range s.Labels {
			if l.Name == "topic" && strings.HasPrefix(l.Value, "__") {
				t.Errorf("internal topic in %s", s.Name)
			}
		}
	}
	members := res.Extra["members"].([]map[string]any)
	if len(members) != 1 || members[0]["client_host"] != "172.24.0.4" || members[0]["assigned"] != 3 {
		t.Errorf("members %v", members)
	}
	parts := res.Extra["partitions"].([]map[string]any)
	if len(parts) != 5 || parts[0]["topic"] != "ledger" || parts[0]["state"] != "offline" || parts[2]["state"] != "under_replicated" {
		t.Errorf("partitions %v", parts)
	}
	if q := res.Extra["quorum"].([]map[string]any); q[0]["voters"] != 1 {
		t.Errorf("quorum %v", q)
	}

	// The light scrape repeats the heavy numbers and sends no extra.
	light := k.Scrape(context.Background(), target(), false)
	if light.Extra != nil || value(t, light.Samples, "watchlog_kafka_topic_size_bytes", "topic", "orders") != 95_000 {
		t.Errorf("light scrape: extra %v", light.Extra)
	}
}

// A partition that doesn't answer one scrape counts with its last end offset, so the topic's
// sum never goes back (a rate would read the drop as a reset and spike); with none answering,
// or one never seen, the topic has no sum.
func TestEndOffsetsKeepAPartitionThatMissedAScrape(t *testing.T) {
	f := recorded(1)
	k := New()
	k.Ports = nil
	k.Connect = func(context.Context, integrations.Target) (Admin, error) { return f, nil }
	ends := func() map[string]float64 {
		out := map[string]float64{}
		for _, s := range k.Scrape(context.Background(), target(), false).Samples {
			if s.Name == "watchlog_kafka_topic_end_offset" {
				out[s.Labels[0].Value] = s.Value
			}
		}
		return out
	}
	end := func() (float64, bool) { v, ok := ends()["orders"]; return v, ok }
	if v, ok := end(); !ok || v != 1189 {
		t.Fatalf("first scrape: %v %v", v, ok)
	}
	f.ends["orders"] = map[int32]kadm.ListedOffset{0: {Offset: 10}, 1: {Offset: 5}, 2: {Offset: -1, Err: kerr.RequestTimedOut}}
	if v, ok := end(); !ok || v != 10+5+1189 {
		t.Errorf("a partition missed: %v %v, want 1204", v, ok)
	}
	f.ends["orders"] = map[int32]kadm.ListedOffset{}
	if v, ok := end(); ok {
		t.Errorf("no partition answered: %v, want no sum", v)
	}
	if _, ok := ends()["ledger"]; ok {
		t.Errorf("ledger has a partition never seen, and a sum")
	}
}

// The consumer is killed: the group stays Stable with its member for the session
// timeout (measured ~45 s), then Empty with none. The members it had are named, with the
// first scrape that saw it empty, until it has members again.
func TestLastMembers(t *testing.T) {
	f := recorded(1)
	now := time.Unix(1_794_535_000, 0)
	k := New()
	k.Ports = nil
	k.Now = func() time.Time { return now }
	k.Connect = func(context.Context, integrations.Target) (Admin, error) { return f, nil }
	res := k.Scrape(context.Background(), target(), true)
	if got := res.Extra["last_members"].([]map[string]any); len(got) != 0 {
		t.Fatalf("last members while consuming: %v", got)
	}
	f.setGroup("Empty", 0, 1029)
	now = now.Add(time.Minute)
	left := now.Unix()
	res = k.Scrape(context.Background(), target(), true)
	last := res.Extra["last_members"].([]map[string]any)
	if len(last) != 1 || last[0]["group"] != "audit" || last[0]["client_host"] != "172.24.0.4" || last[0]["left_at"] != left {
		t.Fatalf("last members: %v", last)
	}
	if value(t, res.Samples, "watchlog_kafka_group_members", "group", "audit") != 0 ||
		value(t, res.Samples, "watchlog_kafka_group_state", "group", "audit", "state", "Empty") != 1 {
		t.Error("empty group's series")
	}
	now = now.Add(5 * time.Minute)
	f.setGroup("Empty", 0, 2000)
	res = k.Scrape(context.Background(), target(), true)
	if last := res.Extra["last_members"].([]map[string]any); len(last) != 1 || last[0]["left_at"] != left {
		t.Fatalf("left_at moved: %v", last)
	}
	f.setGroup("Stable", 1, 0)
	res = k.Scrape(context.Background(), target(), true)
	if last := res.Extra["last_members"].([]map[string]any); len(last) != 0 {
		t.Fatalf("members back, still listed: %v", last)
	}
}

func TestPermissions(t *testing.T) {
	f := recorded(1)
	f.groupsErr = kerr.GroupAuthorizationFailed
	f.dirsErr = kerr.ClusterAuthorizationFailed
	k := New()
	k.Ports = nil
	k.Connect = func(context.Context, integrations.Target) (Admin, error) { return f, nil }
	res := k.Scrape(context.Background(), target(), true)
	got := map[string]string{}
	for _, p := range res.Permissions {
		got[p.Tab] = p.Missing
	}
	if got["consumer_groups/lag"] != "Describe on every group" || got["topics/largest"] != "Describe on the cluster" {
		t.Errorf("permissions %v", got)
	}
	if has(res.Samples, "watchlog_kafka_group_lag") {
		t.Error("lag without Describe on groups")
	}
	p := k.Probe(context.Background(), target())
	if p.Code != integrations.ProbePermission || len(p.Missing) != 2 || p.Facts["auth"] != "off" || p.Facts["brokers"] != 2 {
		t.Errorf("probe %+v", p)
	}
}

func TestConnectFails(t *testing.T) {
	k := New()
	k.Connect = func(context.Context, integrations.Target) (Admin, error) {
		return nil, kerr.SaslAuthenticationFailed
	}
	res := k.Scrape(context.Background(), target(), false)
	if res.State != integrations.StateError || res.ErrorCode != integrations.ProbeAuthFailed {
		t.Errorf("%+v", res)
	}
	if p := k.Probe(context.Background(), target()); p.Code != integrations.ProbeAuthFailed {
		t.Errorf("probe %+v", p)
	}
	if res := k.Scrape(context.Background(), integrations.Target{}, false); res.State != integrations.StateError {
		t.Error("no members")
	}
}

func TestVersionOf(t *testing.T) {
	for in, want := range map[string]string{"v4.1": "4.1", "at least v4.1": "4.1+", "unknown custom version": "", "v3.9": "3.9"} {
		if got := VersionOf(in); got != want {
			t.Errorf("%q → %q, want %q", in, got, want)
		}
	}
}

func TestFallback(t *testing.T) {
	ms := []integrations.Member{{Name: "kafka-0", Address: "10.0.0.5:9092"}, {Name: "kafka-1", Address: "10.0.0.6:9092"}}
	if got := Fallback(ms, "kafka-1.kafka-headless.shop.svc.cluster.local"); got != "10.0.0.6:9092" {
		t.Errorf("pod DNS name → %q", got)
	}
	if got := Fallback(ms, "kafka"); got != "" {
		t.Errorf("two members, no match → %q", got)
	}
	one := []integrations.Member{{Name: "kafka-e2e-kafka-1", Address: "172.24.0.2:9092"}}
	if got := Fallback(one, "kafka"); got != "172.24.0.2:9092" {
		t.Errorf("Compose service name → %q", got)
	}
	if !loopback("localhost") || !loopback("127.0.0.1") || loopback("kafka") {
		t.Error("loopback")
	}
}

// Strimzi's JMX exporter names (its kafka-metrics ConfigMap): per-topic rows and the
// all-topics row; requests split by API version.
const strimzi = `# TYPE kafka_server_brokertopicmetrics_bytesin_total counter
kafka_server_brokertopicmetrics_bytesin_total 5000.0
kafka_server_brokertopicmetrics_bytesin_total{topic="orders"} 4000.0
kafka_server_brokertopicmetrics_bytesin_total{topic="ledger"} 1000.0
kafka_server_brokertopicmetrics_bytesout_total{topic="orders"} 3000.0
kafka_server_brokertopicmetrics_messagesin_total 120.0
kafka_network_requestmetrics_requests_total{request="Produce",version="9"} 40.0
kafka_network_requestmetrics_requests_total{request="Produce",version="11"} 2.0
kafka_network_requestmetrics_requests_total{request="Fetch",version="16"} 70.0
kafka_network_requestmetrics_totaltimems{request="Produce",quantile="0.99"} 41.0
kafka_network_requestmetrics_totaltimems{request="Produce",quantile="0.50"} 2.0
kafka_network_requestmetrics_totaltimems{request="FetchConsumer",quantile="0.99"} 502.0
kafka_network_requestmetrics_totaltimems{request="FetchFollower",quantile="0.99"} 500.0
kafka_network_requestmetrics_totaltimems{request="Produce",quantile="0.75"} 3.0
kafka_server_brokertopicmetrics_bytesin_oneminuterate 33.0
jvm_memory_bytes_used{area="heap"} 1.0e8
`

func TestInternals(t *testing.T) {
	out, err := Internals(strings.NewReader(strimzi), "kafka-0")
	if err != nil {
		t.Fatal(err)
	}
	for _, c := range []struct {
		name  string
		want  float64
		pairs []string
	}{
		{"watchlog_kafka_internal_bytes_in_total", 5000, []string{"member", "kafka-0"}},
		{"watchlog_kafka_internal_bytes_out_total", 3000, nil},
		{"watchlog_kafka_internal_messages_in_total", 120, nil},
		{"watchlog_kafka_internal_requests_total", 42, []string{"request", "Produce"}},
		{"watchlog_kafka_internal_requests_total", 70, []string{"request", "Fetch"}},
		{"watchlog_kafka_internal_request_ms", 41, []string{"request", "Produce", "quantile", "p99"}},
		{"watchlog_kafka_internal_request_ms", 2, []string{"request", "Produce", "quantile", "p50"}},
		{"watchlog_kafka_internal_request_ms", 502, []string{"request", "FetchConsumer", "quantile", "p99"}},
	} {
		if got := value(t, out, c.name, c.pairs...); got != c.want {
			t.Errorf("%s %v = %v, want %v", c.name, c.pairs, got, c.want)
		}
	}
	if len(out) != 8 {
		t.Errorf("%d samples: %v", len(out), out)
	}
}

// A broker with no Prometheus endpoint is probed less and less often (0.13.0): every probe
// is three refused connections, which the service map counted as the collector failing to
// reach Kafka (about 9% of its connections on the demo).
func TestInternalsProbesBackOff(t *testing.T) {
	var probes int
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		probes++
		http.NotFound(w, r)
	}))
	defer srv.Close()
	host, port, _ := net.SplitHostPort(srv.Listener.Addr().String())
	now := time.Date(2026, 11, 22, 0, 0, 0, 0, time.UTC)
	k := New()
	k.Ports = []string{port}
	k.Now = func() time.Time { return now }
	tgt := integrations.Target{ID: "svc", Members: []integrations.Member{{Name: "kafka-0", Address: net.JoinHostPort(host, "9092")}}}
	var at []time.Duration
	start := now
	for m := 0; m <= 48*60; m++ { // two days, a scrape a minute
		now = start.Add(time.Duration(m) * time.Minute)
		before := probes
		k.readInternals(context.Background(), tgt, map[string]any{}, false)
		if probes > before {
			at = append(at, now.Sub(start))
		}
	}
	// 0, then waits of 10, 20, 40, 80 … minutes, capped at a day.
	if len(at) < 6 || at[0] != 0 || at[1] != 11*time.Minute || at[2] != 32*time.Minute {
		t.Fatalf("probes at %v", at)
	}
	if len(at) > 12 {
		t.Fatalf("%d probes in two days: %v", len(at), at)
	}
	for i := 2; i < len(at); i++ {
		if gap := at[i] - at[i-1]; gap > InternalsRecheckMax+time.Minute {
			t.Fatalf("gap %v over the cap: %v", gap, at)
		}
	}
}

// Between two scrapes a broker took over as controller, a partition's leader moved, an
// ISR shrank and the group's member came back with a new id (1.7): each is counted and
// named once; the scrape after that adds nothing.
func TestChanges(t *testing.T) {
	f := recorded(1)
	now := time.Unix(1_794_535_000, 0)
	k := New()
	k.Ports = nil
	k.Now = func() time.Time { return now }
	k.Connect = func(context.Context, integrations.Target) (Admin, error) { return f, nil }
	first := k.Scrape(context.Background(), target(), true)
	for _, n := range []string{"watchlog_kafka_leader_moves_total", "watchlog_kafka_isr_shrinks_total", "watchlog_kafka_controller_moves_total"} {
		if v := value(t, first.Samples, n); v != 0 {
			t.Errorf("first scrape %s = %v", n, v)
		}
	}
	if v := value(t, first.Samples, "watchlog_kafka_group_rebalances_total", "group", "audit"); v != 0 {
		t.Errorf("first scrape rebalances %v", v)
	}
	now = now.Add(time.Minute)
	f.meta.Controller = 2
	orders := f.meta.Topics["orders"]
	p0 := orders.Partitions[0]
	p0.Leader = 2
	orders.Partitions[0] = p0
	p1 := orders.Partitions[1]
	p1.ISR = []int32{}
	orders.Partitions[1] = p1
	f.meta.Topics["orders"] = orders
	f.lags["audit"].Members[0].MemberID = "kmeasure-consume-new"
	res := k.Scrape(context.Background(), target(), true)
	for _, c := range []struct {
		name string
		want float64
	}{
		{"watchlog_kafka_leader_moves_total", 1},
		{"watchlog_kafka_isr_shrinks_total", 1},
		{"watchlog_kafka_isr_expands_total", 0},
		{"watchlog_kafka_controller_moves_total", 1},
	} {
		if v := value(t, res.Samples, c.name); v != c.want {
			t.Errorf("%s = %v, want %v", c.name, v, c.want)
		}
	}
	if v := value(t, res.Samples, "watchlog_kafka_group_rebalances_total", "group", "audit"); v != 1 {
		t.Errorf("rebalances %v", v)
	}
	evs := res.Extra["events"].([]event)
	kinds := map[string]event{}
	for _, e := range evs {
		kinds[e.Kind] = e
	}
	if len(evs) != 5 || kinds["controller_moved"].To == nil || *kinds["controller_moved"].To != 2 ||
		kinds["leader_moved"].Topic != "orders" || *kinds["leader_moved"].Partition != 0 || *kinds["leader_moved"].From != 1 ||
		kinds["isr_shrunk"].Count != 1 || kinds["member_left"].Host != "172.24.0.4" || kinds["member_joined"].Group != "audit" {
		t.Errorf("events %+v", evs)
	}
	now = now.Add(time.Minute)
	again := k.Scrape(context.Background(), target(), true)
	if n := len(again.Extra["events"].([]event)); n != 5 {
		t.Errorf("a quiet scrape added events: %d", n)
	}
	if v := value(t, again.Samples, "watchlog_kafka_group_rebalances_total", "group", "audit"); v != 1 {
		t.Errorf("rebalances after a quiet scrape %v", v)
	}
	// A day later the events are gone; the counters stay.
	now = now.Add(Remember + time.Minute)
	later := k.Scrape(context.Background(), target(), true)
	if n := len(later.Extra["events"].([]event)); n != 0 || value(t, later.Samples, "watchlog_kafka_leader_moves_total") != 1 {
		t.Errorf("after a day: %d events", n)
	}
}

// The lag of each partition (the 50 lagging most) with who has it, the disk under the log
// directories, and partitions under min.insync.replicas once a heavy scrape read it (1.7).
func TestPartitionsDiskMinISR(t *testing.T) {
	f := recorded(1)
	d := f.dirs[1]["/tmp/kafka-logs"]
	d.TotalBytes, d.UsableBytes = 62_671_097_856, 10_760_536_064
	f.dirs[1]["/tmp/kafka-logs"] = d
	f.dirs[1]["/data2"] = kadm.DescribedLogDir{Broker: 1, Dir: "/data2", TotalBytes: 62_671_097_856, UsableBytes: 10_760_536_064}
	f.cfgs[0].Configs = append(f.cfgs[0].Configs, kadm.Config{Key: "min.insync.replicas", Value: str("2")})
	// 60 lagging partitions in a second group: only the 50 lagging most are kept.
	big := kadm.GroupLag{"orders": {}}
	for i := range int32(60) {
		big["orders"][i] = kadm.GroupMemberLag{Topic: "orders", Partition: i, Commit: kadm.Offset{At: 1}, Lag: int64(100 + i)}
	}
	f.groups["etl"] = kadm.ListedGroup{Group: "etl", State: "Empty"}
	f.lags["etl"] = kadm.DescribedGroupLag{Group: "etl", State: "Empty", Lag: big}
	k := New()
	k.Ports = nil
	k.Connect = func(context.Context, integrations.Target) (Admin, error) { return f, nil }
	res := k.Scrape(context.Background(), target(), true)
	if v := value(t, res.Samples, "watchlog_kafka_broker_disk_total_bytes", "broker", "1"); v != 62_671_097_856 {
		t.Errorf("disk total %v (two directories on one filesystem count once)", v)
	}
	if v := value(t, res.Samples, "watchlog_kafka_broker_disk_usable_bytes", "broker", "1"); v != 10_760_536_064 {
		t.Errorf("disk usable %v", v)
	}
	if value(t, res.Samples, "watchlog_kafka_topic_min_insync_replicas", "topic", "orders") != 2 {
		t.Error("min.insync.replicas")
	}
	if has(res.Samples, "watchlog_kafka_partitions_under_min_isr") {
		t.Error("under min ISR before any heavy scrape read it")
	}
	n := 0
	for _, s := range res.Samples {
		if s.Name == "watchlog_kafka_group_partition_lag" {
			n++
		}
	}
	pl := res.Extra["partition_lag"].([]map[string]any)
	if n != TopPartitionLag || len(pl) != TopPartitionLag || pl[0]["lag"] != int64(159) || pl[0]["group"] != "etl" {
		t.Errorf("%d partition series, rows %v", n, pl[:2])
	}
	if v := value(t, res.Samples, "watchlog_kafka_group_partition_lag", "group", "etl", "partition", "59"); v != 159 {
		t.Errorf("partition 59 lag %v", v)
	}
	light := k.Scrape(context.Background(), target(), false)
	if v := value(t, light.Samples, "watchlog_kafka_partitions_under_min_isr"); v != 3 {
		t.Errorf("under min ISR %v", v)
	}
	if v := value(t, light.Samples, "watchlog_kafka_topic_under_min_isr_partitions", "topic", "orders"); v != 3 {
		t.Errorf("orders under min ISR %v", v)
	}
	heavy := k.Scrape(context.Background(), target(), true)
	parts := heavy.Extra["partitions"].([]map[string]any)
	if parts[2]["state"] != "under_min_isr" {
		t.Errorf("partitions %v", parts)
	}
}

// BenchmarkScrape is a light scrape at the caps' shape (SPEC §6.1): 200 topics of 12
// partitions on 3 brokers, 100 groups of 4 members, each lagging on one topic's 12
// partitions, compared with the scrape before.
func BenchmarkScrape(b *testing.B) {
	f := recorded(1)
	f.meta.Brokers = kadm.BrokerDetails{{NodeID: 1, Host: "k1"}, {NodeID: 2, Host: "k2"}, {NodeID: 3, Host: "k3"}}
	f.meta.Topics = kadm.TopicDetails{}
	f.ends = kadm.ListedOffsets{}
	f.groups = kadm.ListedGroups{}
	f.lags = kadm.DescribedGroupLags{}
	for i := range 200 {
		name := "topic-" + strconv.Itoa(i)
		ps := kadm.PartitionDetails{}
		ends := map[int32]kadm.ListedOffset{}
		for p := range int32(12) {
			ps[p] = kadm.PartitionDetail{Topic: name, Partition: p, Leader: p%3 + 1, Replicas: []int32{1, 2, 3}, ISR: []int32{1, 2, 3}}
			ends[p] = kadm.ListedOffset{Topic: name, Partition: p, Offset: 1_000_000}
		}
		f.meta.Topics[name] = kadm.TopicDetail{Topic: name, Partitions: ps}
		f.ends[name] = ends
	}
	for g := range 100 {
		name := "group-" + strconv.Itoa(g)
		topic := "topic-" + strconv.Itoa(g)
		var ms []kadm.DescribedGroupMember
		for m := range 4 {
			ms = append(ms, kadm.DescribedGroupMember{MemberID: name + "-" + strconv.Itoa(m), ClientID: name, ClientHost: "/10.0.0." + strconv.Itoa(m)})
		}
		lag := kadm.GroupLag{topic: {}}
		for p := range int32(12) {
			lag[topic][p] = kadm.GroupMemberLag{Member: &ms[p%4], Topic: topic, Partition: p, Commit: kadm.Offset{At: 999_000}, Lag: int64(g*10 + int(p))}
		}
		f.groups[name] = kadm.ListedGroup{Group: name, State: "Stable"}
		f.lags[name] = kadm.DescribedGroupLag{Group: name, State: "Stable", Members: ms, Lag: lag}
	}
	k := New()
	k.Ports = nil
	k.Connect = func(context.Context, integrations.Target) (Admin, error) { return f, nil }
	tgt := target()
	tgt.Members = nil
	tgt.Members = []integrations.Member{{Name: "k1", Address: "127.0.0.1:1"}}
	k.Scrape(context.Background(), tgt, true)
	b.ReportAllocs()
	b.ResetTimer()
	for range b.N {
		k.Scrape(context.Background(), tgt, false)
	}
}

// endSums at the most topics kept (200), 12 partitions each, with the last answers kept.
func BenchmarkEndSums(b *testing.B) {
	k := New()
	names := make([]string, TopTopics)
	parts := map[string]int{}
	ends := kadm.ListedOffsets{}
	for i := range names {
		n := "topic-" + strconv.Itoa(i)
		names[i] = n
		parts[n] = 12
		ends[n] = map[int32]kadm.ListedOffset{}
		for p := range int32(12) {
			ends[n][p] = kadm.ListedOffset{Topic: n, Partition: p, Offset: int64(i) * 1000}
		}
	}
	b.ReportAllocs()
	for b.Loop() {
		k.endSums("svc1", names, parts, ends)
	}
}
