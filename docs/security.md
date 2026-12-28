# Security: what the WatchLog agent can access

Status: Docker mode (Phase 1) and Kubernetes (Phase 2, in progress) are implemented as described below.
This document MUST be updated in the same change whenever the agent's access changes (SPEC §15.1).
The public `/security` page on the site is generated from the same facts.

## Principles (SPEC §6.6, §14)

- Read-only. The agent never executes remote commands and never writes to the cluster.
- Never stored, logged or sent: environment variable values, Secrets, ConfigMap data, request payloads, TLS contents. What passes through the agent's memory on the way, and what is never read at all, is under [Environment values](#environment-values).
- Agents push over HTTPS (TLS 1.2+); the backend never connects into customer clusters.

## Environment values

WatchLog never stores, logs or sends the value of an environment variable. Some answers the agent gets hold them all the same.

**What passes through the agent's memory and is dropped:**

| Source                                                                                   | What arrives                                                                                                                                                                                                                                                                                                                                          | What becomes of it                                                                                                                                                                                                                                                                                                                                          |
| ---------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Docker, since 0.1.0                                                                      | `Config.Env` in the answer to `/containers/{id}/json`; the API can't leave it out                                                                                                                                                                                                                                                                     | Never decoded: the agent's type for the answer has no field for it, nor for the command                                                                                                                                                                                                                                                                     |
| Kubernetes, since 0.1.0                                                                  | The API server sends whole objects. Values written out in a container's spec (`env: value:`) come with pods, Deployments, ReplicaSets, StatefulSets, DaemonSets, Jobs and CronJobs, and again in the annotation `kubectl.kubernetes.io/last-applied-configuration`; a command that `kubectl … --record` wrote down is in `kubernetes.io/change-cause` | Since 1.30.3 never decoded: those seven kinds are read into types without an environment, a command or any other annotation than the allow-list's (`agent/internal/k8s/wire`, ADR-343), before anything is cached. Until 1.30.2 the whole object was decoded and trimmed before the cache (ADR-053), which kept `change-cause` in memory; it was never sent |
| systemd, 0.9.0 to 1.30.1                                                                 | The unit's `Environment` property, with the values its unit file sets; asked for with all of a unit's properties (`GetAll`), for services, and since 0.10.0 for those that timers start                                                                                                                                                               | Dropped as it was decoded. Since 1.30.2 it doesn't arrive: each property is asked for by its name (`Properties.Get`), never `Environment` or `EnvironmentFiles` (ADR-340). Agents have to be updated for this                                                                                                                                               |
| Crontabs, since 0.10.0; supervisord's configuration, since 0.9.0; PHP-FPM's, since 1.7.0 | Lines that set a variable, in files read for something else                                                                                                                                                                                                                                                                                           | The line is read and skipped                                                                                                                                                                                                                                                                                                                                |

"Never decoded" means that a value is only ever in the answer as it came over the connection, until Go uses that memory again. Requests for these answers aren't logged at any verbosity, and an error about one never quotes it. Tests hold all of this: they plant a value in every place above and look for it in each decoded object, the caches, the log and everything sent, with whole, broken and refused answers (`TestNoEnvironmentFromDocker`, `TestNoEnvironmentFromKubernetes`, `TestNoEnvironmentInErrors`). CI fails if one is found.

**What is never read at all:**

- **Secrets and ConfigMaps:** the agents have no permission and never ask. A value that a pod takes from one is only a reference (`valueFrom`, `envFrom`) in its spec. The integrations collector reads one Secret only when a user names it and grants it.
- **`/proc/<pid>/environ`,** or the kernel's pointers to it: a test fails on any line of the source that opens it.
- **Environment files** that a unit names (`EnvironmentFile=`).
- **TLS contents.**

What a program itself writes is another matter: a log line, a probe's output or a health check's command can hold a value. Those are redacted by pattern before they leave the host (below).

## Kubernetes — Phase 2

Two binaries (ADR-048): the **cluster-agent** (one replica, leader election) reads the Kubernetes API; the **node agent** (DaemonSet) reads its own node. Installed with the Helm chart `deploy/helm/watchlog-agent` (or as part of `deploy/helm/watchlog`); the test manifests `deploy/test/k8s/agents.yaml` use the same settings.

### Cluster-agent RBAC (ADR-052, ADR-060)

| Resource                                                                                                                  | Verbs               | Why                                                                                     |
| ------------------------------------------------------------------------------------------------------------------------- | ------------------- | --------------------------------------------------------------------------------------- |
| nodes, namespaces, pods, persistentvolumeclaims                                                                           | get, list, watch    | Inventory, node and pod views                                                           |
| deployments, replicasets, statefulsets, daemonsets                                                                        | get, list, watch    | Workload views, change markers (ReplicaSets: owners)                                    |
| jobs, cronjobs, horizontalpodautoscalers                                                                                  | get, list, watch    | Workload views                                                                          |
| events (`events.k8s.io`)                                                                                                  | get, list, watch    | Kubernetes events (SPEC §4.6)                                                           |
| services, endpointslices (`discovery.k8s.io`)                                                                             | get, list, watch    | Service map: cluster IPs and the pods behind them                                       |
| ingresses (`networking.k8s.io`)                                                                                           | get, list, watch    | The hosts whose certificates are checked (ADR-222)                                      |
| tokenreviews (`authentication.k8s.io`)                                                                                    | create              | Authenticate node agents asking for their pod map                                       |
| `pods/log`, only while `logs.enabled` (default on)                                                                        | get                 | Logs on demand: a container's last lines (ADR-167)                                      |
| clusterrolebindings, rolebindings (`rbac.authorization.k8s.io`), only while `security.enabled` (default on; since 1.32.0) | get, list, watch    | [Security](#security-checks--1320-adr-348-to-adr-351): who is a cluster admin (ADR-351) |
| leases (`coordination.k8s.io`), **own namespace only** (Role)                                                             | get, create, update | Leader election                                                                         |

No access to Secrets, ConfigMaps, `nodes/proxy` or PersistentVolumes. Ingresses keep only class, hosts, TLS hosts and the addresses in their status, never the TLS Secret's name (ADR-222). Services keep only type, cluster IPs, port numbers and names, selector and external name; EndpointSlices only addresses, readiness, node and the pod they point to (ADR-101). Role bindings keep their role, and the accounts only of a binding to `cluster-admin` (ADR-351). The cluster-wide IP map (`GET /v1/ipmap`, pod IPs → workloads, cluster IPs → Services, node IPs) is served only to node agents, authenticated like the pod map (ADR-066). Objects with a pod's spec are decoded into types without an environment (ADR-343, [Environment values](#environment-values)). Before caching, objects are trimmed (ADR-053): no `managedFields`, environment variables, `envFrom`, commands, args, probe or lifecycle commands, container termination messages or node image lists; annotations only from an allow-list (`deployment.kubernetes.io/revision`, `kubernetes.io/config.mirror`, and `scrape`, `port` and `path` of `watchlog.io/` and `prometheus.io/`, ADR-236). `kubernetes.io/change-cause` left the list in 1.30.3: nothing used it, and `kubectl patch … --record` writes its whole patch there.

### Node agent RBAC

| Resource      | Verbs | Why                                               |
| ------------- | ----- | ------------------------------------------------- |
| `nodes/stats` | get   | The node's own kubelet `/stats/summary` (ADR-049) |

The node agent never talks to the API server. It does not use the container runtime's CRI socket (read-write) or `nodes/proxy` (allows exec through the kubelet). Container names come from the cluster-agent's pod map.

### Node agent pod settings (ADR-060)

- `hostNetwork: false`, **`hostPID: false`**, runs as uid/gid 65532, `runAsNonRoot`, read-only root filesystem, `allowPrivilegeEscalation: false`, **all capabilities dropped, none added** (with eBPF: uid 0 with `BPF` and `PERFMON` only, see below), seccomp `RuntimeDefault`.
- Read-only hostPath mounts: `/proc` → `/host/proc` (host CPU, memory, disk and network counters), `/sys` → `/host/sys` (cgroups of the node's pods), `/` → `/host/root` (filesystem usage of local mounts). Because baseline PodSecurity forbids hostPath, the agent's namespace needs `pod-security.kubernetes.io/enforce: privileged` where PodSecurity admission enforces a stricter level (kind, k3s and kubeadm enforce nothing by default). The chart itself does not label the namespace (Helm's `--create-namespace` cannot); the install command shown in Settings creates the `watchlog` namespace and labels it `pod-security.kubernetes.io/enforce=privileged` in plain sight before `helm install`, and the chart's notes print the label command for installs without it (ADR-070). The agent itself needs no other privilege.
- Measured on kind: without `hostPID`, `cgroup.procs` of other pods shows no PIDs (the kernel translates PIDs into the reader's namespace), so sandboxes are recognised through the pod map instead of the process name; `hostPID` is not needed.
- emptyDir at `/var/lib/watchlog-agent` for the buffer and the cached pod map.

### Pod map (ADR-066)

- Served by the cluster-agent at `https://<release>-cluster-agent.<namespace>.svc:8443/v1/podmap`, TLS 1.2+. The chart generates a CA and the service certificate once (kept on upgrades) in the Secret `<release>-podmap-tls`; the cluster-agent mounts it, node agents mount only its `ca.crt` key. Neither agent has RBAC on Secrets: the kubelet mounts them.
- Node agents present a projected ServiceAccount token with audience `watchlog-cluster-agent` (1 h, rotated by the kubelet). The cluster-agent checks it with a TokenReview, requires the node agents' ServiceAccount, finds the node from the token's bound pod (or the `node-name` claim on 1.32+) and answers only with that node's pods: namespace, name, workload and container IDs → names. Reviews are cached 5 minutes (refusals 30 s).
- Pod UIDs and container IDs are used only to join; they are never metric labels.

### Kubelet connection (ADR-051)

`https://$HOST_IP:10250/stats/summary` with the node agent's ServiceAccount token, only to the node's own kubelet. `kubelet.tls: auto` (default) verifies against the cluster CA and falls back to an unverified connection only if verification fails; the heartbeat reports `kubelet_tls: verified | unverified`. Measured: k3s verifies; kind and kubeadm serve self-signed kubelet certificates (unverified). `verify` never falls back; `skip` never verifies.

### Data sent from Kubernetes

- Cluster-agent: object summaries (`POST /ingest/v1/objects`), events (`POST /ingest/v1/events`: involved object, reason, message, count, times), `watchlog_kube_*` state series (labels `namespace`, `pod`, `container`, `node`, `workload_kind`, `workload`, `qos_class`, condition/phase/reason/state; never UIDs, IPs or images). Pod IPs appear only in object summaries.
- Node agent: host series (`node` label), container series from cgroups and pod series from the kubelet summary (network, ephemeral storage, writable layer, PVC usage where the volume plugin reports it), with the labels above; `watchlog_agent_unmapped_containers_total` counts containers and pods it could not name.

## Linux capabilities (node agent) — Phase 4 (eBPF, ADR-099, ADR-105)

With `agent.networkFlows.enabled` (the default; ADR-107) the node agent container runs as **uid 0 with every capability dropped except `BPF` and `PERFMON`**, no privilege escalation (`no_new_privs`), a read-only root filesystem, seccomp `RuntimeDefault`, no hostPID and no hostNetwork. With eBPF disabled it runs as uid 65532 with no capabilities, as in Phase 2.

| Capability     | Why                                                                                      | Status                                                                                   |
| -------------- | ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `BPF`          | Create the flow maps and load the programs (`bpf()`)                                     | **used** with eBPF                                                                       |
| `PERFMON`      | Load tracing programs (BTF raw tracepoints, fentry/fexit) that read kernel socket fields | **used** with eBPF                                                                       |
| `SYS_RESOURCE` | Raise the memlock limit for maps on kernels before 5.11                                  | not used: measured unnecessary on 6.8 (maps are charged to the memory cgroup since 5.11) |
| `SYS_PTRACE`   | —                                                                                        | not used: connections are attributed by cgroup id, not by `/proc/<pid>` (ADR-099)        |
| `NET_ADMIN`    | —                                                                                        | not used: no socket filter or tc program                                                 |

**Why uid 0:** Linux gives capabilities added to a non-root process only through ambient capabilities, which Kubernetes cannot set. File capabilities on the binary would need `allowPrivilegeEscalation: true`. Measured on kernel 6.8: as uid 65532 with `BPF` and `PERFMON` added, the effective set is empty and map creation fails with EPERM; as uid 0 with only those two, the programs load and attach under the runtime's default seccomp profile. Mounts stay read-only, and without `DAC_OVERRIDE` root still cannot write host files.

**What the programs read:**

- **TCP:** the socket's destination address and port, its local port and state (to adopt connections open before the agent started, ADR-108), its state changes, retransmits and the byte counts passed to `tcp_sendmsg` and `tcp_cleanup_rbuf`. Never TCP payloads. Counters are aggregated in the kernel per (cgroup, destination, port) and drained every 15 s; there is no per-connection event stream.
- **DNS (UDP port 53):** the 12-byte header of each response for the outcome (NOERROR, NXDOMAIN, SERVFAIL, timeout).
- **DNS answers (ADR-104):** a successful response with answers is copied, at most 512 bytes of the DNS message, to the agent. The agent reads only the question name and the A, AAAA and CNAME answer records, to name the external destinations that container then connects to. The names stay in agent memory, capped at 10,000 entries, for the record's TTL (at least 60 s, and while connections to that address continue). They are never written to disk and never sent except as an external edge's destination label, such as `api.stripe.com:443`. The message bytes are dropped after parsing; other record types are only skipped.
- **DNS search-path misses (ADR-113):** an NXDOMAIN response is copied up to the end of its question, at most 272 bytes. The agent reads only the question name, checks whether it ends in one of the search domains from the agent's own `/etc/resolv.conf`, and counts it. The name is not kept.
- **HTTP/1.x request and status lines (ADR-139, v0.3):** the first 16 bytes of each message a traced TCP socket sends (`tcp_sendmsg`) and receives (`tcp_recvmsg`, read in `tcp_cleanup_rbuf` after the copy), which is enough to recognise a method (`GET /`) or a status line (`HTTP/1.1 503`). The kernel keeps only the method class (read or write), the status code (21 slots: the common codes and one per class) and the latency from request to response, added up per (cgroup, peer, port, client or server side). The 16 bytes are never copied out of the kernel: no path, query string, header or body leaves it, and nothing is stored per request. TLS is never decrypted, so HTTPS shows connections only; HTTP/2 and gRPC are not parsed. Off with `agent.networkFlows.http: false` (`--ebpf-http=false` in Docker), which leaves flows and DNS as they were.
- **Never:** other application payloads (anything past those 16 bytes, and anything on sockets that aren't HTTP), and no TLS inspection, ever.

The BPF programs are licensed `GPL-2.0-only OR MIT` and declare "Dual MIT/GPL": the kernel requires a GPL-compatible licence for the helpers they use, and the MIT side keeps the object compatible with the agent's AGPL-3.0 licence (ADR-105).

## Docker mode — Phase 1, eBPF in Phase 4

The install command shown in Settings → Clusters (`backend/src/modules/clusters/install.ts`, ADR-023, ADR-105):

```bash
docker run -d --name watchlog-agent --restart unless-stopped \
  --pid host \
  --user 0:65532 --cap-drop ALL --cap-add BPF --cap-add PERFMON \
  --security-opt no-new-privileges \
  -v /var/run/docker.sock:/var/run/docker.sock:ro \
  -v /proc:/host/proc:ro -v /sys:/host/sys:ro -v /:/host/root:ro,rslave \
  -v watchlog-agent-state:/var/lib/watchlog-agent \
  -e WATCHLOG_TOKEN=<token> -e WATCHLOG_ENDPOINT=<endpoint> \
  ghcr.io/watchlog-light/agent:<version> --mode=docker
```

| Setting                                                         | Why                                                                                                                                                                                                                                                                                                        |
| --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--user 0:65532 --cap-drop ALL --cap-add BPF --cap-add PERFMON` | eBPF network flows need BPF and PERFMON, which Linux makes effective only for uid 0 (ADR-105). Every other capability, including Docker's default set, is dropped; no `--privileged`. Group 65532 owns the data volume (mode 0770); uid 0 owns the Docker socket                                           |
| `--security-opt no-new-privileges`                              | No privilege gain through setuid binaries or file capabilities                                                                                                                                                                                                                                             |
| `docker.sock:ro`                                                | Only `/_ping`, `/version`, container list/inspect/stats, `/events` and, on request, `/containers/{id}/logs` are called (ADR-024, ADR-167)                                                                                                                                                                  |
| `/proc`, `/sys` read-only                                       | Host and container metrics                                                                                                                                                                                                                                                                                 |
| `/` → `/host/root` read-only                                    | `statfs` of host filesystems and the host's `/etc/hostname` (inside the container `/proc/sys/kernel/hostname` is the container's own name); since 1.32.0 the settings and package databases under [Security checks](#security-checks--1320-adr-348-to-adr-351); files readable without `DAC_OVERRIDE` only |
| `--pid host`                                                    | Required: without it the mounted `/proc` shows only the container's processes, and `/host/proc/1/net/dev` and `/host/proc/1/mountinfo` would describe the container, not the host                                                                                                                          |
| named volume `watchlog-agent-state`                             | On-disk buffer when the backend is unreachable (ADR-022)                                                                                                                                                                                                                                                   |

Measured on Ubuntu 24.04 (Lima VM, kernel 6.8, cgroup v2) by running the exact generated command (Phase 4): eBPF flows enabled with byte counts, the buffer volume writable, container metrics from the Docker socket; every mount above is used. Without BPF and PERFMON the agent reports `ebpf: unsupported` with the reason and everything else works. An install made before Phase 4 used the volume `watchlog-agent-data` (mode 0755, which uid 0 without `DAC_OVERRIDE` cannot write); the command uses a new volume, so re-running it is the whole upgrade (ADR-107). Docker socket reads are verified with the Docker client in slice 6.

## Integrations collector — v0.3 (ADR-131, ADR-133, ADR-134)

A third binary and image, `integrations`, reads the services monitored on the Applications page. The node agent and the cluster-agent are unchanged: no database clients, no Secrets.

- **What it runs:** for each kind of service, a fixed list of read-only statements or commands in the code (`agent/internal/integrations/`). The backend sends targets (addresses and, where needed, a credential), never statements. PostgreSQL sessions are opened with `default_transaction_read_only` and short statement and lock timeouts. One connection per member, 5 s per call; heavy views every 30 s.
- **Kubernetes** (`templates/integrations.yaml`): one Deployment, uid 65532, `runAsNonRoot`, every capability dropped, read-only root filesystem, an emptyDir buffer. Its ServiceAccount has no binding by default. For a password kept in the user's own Secret in the release namespace, WatchLog shows a Role with `get` on that one Secret (`--resource-name`) and its RoleBinding; the collector reads it through the API with its ServiceAccount token.
- **Docker:** one container per host that runs a monitored service: `--network host` to reach the containers' bridge addresses; `--user 0:0` with `--cap-drop ALL` to read root-owned `0600` files under `/etc/watchlog/secrets/` (mounted read-only); `--read-only`, a tmpfs buffer, `no-new-privileges`. No Docker socket.
- **Credentials:** generated or entered passwords are AES-256-GCM encrypted with `WATCHLOG_SECRET_KEY` (ADR-079), bound to their row with associated data (the service's or probe's id), write-only in the API. They are sent only to the collector of the service's cluster and host, over the config endpoint (`Cache-Control: no-store`), kept in memory (`Credential` and `Auth` print as `redacted`), never logged. Changes are recorded in `integration_events` (who, when, IP) without the value; Viewers see the log without IPs.
- **Connection tests (probes):** the connect drawer stores a probe (`integration_probes`) with the access to try, sealed the same way. The collector tries it every 5 s for 15 minutes, or at once on "Check now", and posts the outcome to `/ingest/v1/integrations/probes` (error text, version, a few facts, privileges beyond what's needed); only its own pending probes are updated. When the service is monitored, the sealed password is re-encrypted for the service's row and the probe is deleted.
- **Secret and file references:** on Kubernetes the collector's namespace and ServiceAccount come from the downward API (`WATCHLOG_POD_NAMESPACE`, `WATCHLOG_SERVICE_ACCOUNT`) and are reported in its status, so the Role commands name them. It reads `GET /api/v1/namespaces/<ns>/secrets/<name>` with its token, without client-go; 403 and 404 come back as the fix to run. On Docker, a password file must be a plain name directly under `/etc/watchlog/secrets` (no path, no dot file). Read passwords are kept in memory for a minute.
- **Starting it on Docker:** the service page shows the `docker run` command for a host without a collector. It takes `WATCHLOG_TOKEN` from the host's `watchlog-agent` container with `docker inspect`, so no token is shown or stored.
- **Network:** push only, like the agents (config long-poll, remote_write, status). The backend never connects into a cluster.

## Uptime checks — 1.15.0 (ADR-290)

Uptime monitors check addresses users type. Two checkers run the same Go engine (`agent/internal/uptime`): WatchLog Cloud's prober, from Cloud's server, and the integrations collector, from the user's own network. Every target is treated as hostile.

- **What may be checked (both checkers):** `http` and `https` only, no user info in the URL, at most 2,048 characters; TCP monitors take a host and a port; ping monitors a host. No custom headers, no credentials and no request body in this release. At most 3 redirects, each one checked again.
- **Responses (both checkers):** a monitor without a keyword stops reading after the headers; a keyword monitor reads at most 1 MB (decompressed), then stops. Headers are capped at 64 KB; cookies are never kept. Kept and sent: the status code, the timings (DNS, connect, TLS, first byte, total), the certificate's dates and fingerprint, whether the keyword matched, and an error class with one line. Bodies are never stored, sent or logged.
- **User-Agent:** `WatchLog-Uptime/<version> (+https://watchlog.io/uptime-checks/)`. That page says what the checks are, where they come from and how a site's owner asks us to stop (`abuse@watchlog.io`). Staff add the host to `uptime_blocked_hosts`: the prober drops it from its next poll, its monitors pause as "blocked" (nobody can resume them) and new ones are refused.
- **Accounts:** a verified email before the first monitor (403 `email-unverified`). Read for Owner, Admin and Viewer; changes for Owner and Admin.

### The Cloud prober

- **Addresses:** refused before every connection, after DNS and after every redirect: loopback, private, link-local, carrier-grade NAT, multicast, unspecified, documentation, benchmarking, reserved and the cloud metadata addresses (169.254.169.254, 100.100.100.200, 192.0.0.192), IPv4 and IPv6, including the IPv6 forms that carry an IPv4 (mapped, NAT64, 6to4); and WatchLog's own addresses (`WATCHLOG_UPTIME_DENY` in the backend, `WATCHLOG_PROBER_DENY` in the prober). Every address a name resolves to must pass. The same table is in `lib/egress.ts` and `policy.go`; one shared file of cases (`agent/internal/uptime/testdata/address-classes.json`) runs in both test suites. Names: single-label names, `localhost`, and `.local`, `.internal`, `.home.arpa` and `.localhost` names are refused.
- **Pinning:** the prober resolves the name, checks each address, then dials that exact address. TLS gets the name for SNI and verification; HTTP's Host header is the name. No proxy and no second lookup, so a DNS answer can't change between the check and the connection.
- **DNS:** the checks ask only public resolvers (`WATCHLOG_PROBER_RESOLVERS`, public `ip:port` only; by default 1.1.1.1, 8.8.8.8 and 9.9.9.9) over the internet, never the host's or Docker's, all of them at once for each name, taking the first answer (ADR-304), with every name fully qualified (no search domain). Before that, Go's resolver reads the container's `/etc/hosts`, which holds only `localhost` and the container's own one-label name, both refused by name. So no container or service name of the server resolves for a check, and a public name that resolves to an internal address is refused like the address. The prober's own connection to the backend goes through the container's resolver: Docker's, which knows no container but the prober, then 1.1.1.1 and 9.9.9.9.
- **Checkable by hand:** `watchlog-prober check TARGET` runs one check under these rules and prints the result as JSON; `watchlog-prober selftest` runs, with no network, names that resolve to internal addresses (a stub resolver), internal names, IP literals and refused ports through the engine, and fails unless each is refused before any connection and a public answer gets through.
- **Refused ports** (TCP monitors and URLs): 0; 7, 9, 13, 17 and 19 (echo, discard, daytime, quote, chargen: reflection services); 23 and 2323 (telnet: the first ports botnets scan, so a connect reads as an attack); 25 (SMTP: a connect without mail puts the address on blocklists; 465 and 587 stay open); 111, 135, 137–139 and 445 (rpcbind, Windows RPC, NetBIOS, SMB: worm-scan signatures, never meant to be public).
- **Limits:** per organisation, the plan's monitors and shortest interval (Free 5 monitors every 5 minutes, Pro 50 every minute) and 10 "try it" checks a minute; per target host across all organisations, at most 20 monitors (checked at save); in the prober, a token bucket per host (60 checks a minute, bursts of 10), rechecks and trials included. A check over the bucket is skipped, never counted as down.
- **Its token:** `WATCHLOG_PROBER_TOKEN` (and `_PREVIOUS` during a rotation), compared as a SHA-256 digest in constant time. It opens two routes only: `GET /ingest/v1/uptime/work` (ids, kinds, targets, intervals, timeouts and expectations of the Cloud monitors; nothing else of any organisation) and `POST /ingest/v1/uptime/results`. Any other ingest route answers 403 to it. The work route exists only in Cloud.
- **Its own network:** the prober reaches the backend as anyone does, through the public ingest host, and listens on nothing. It doesn't trust a failure as a site's: a check counts only when reference addresses on the internet answered at the same time, so the prober's own network trouble is a gap, never downtime.
- **The container:** its own image, `FROM scratch` with the static binary, CA certificates and a nonroot user; uid 65532; read-only root filesystem; every capability dropped; `no-new-privileges`; no volumes, no Docker socket; memory, CPU and process limits. Ping uses an unprivileged ICMP socket (`net.ipv4.ping_group_range`), no raw socket.
- **Enforced on the production server, beside the prober's own rules:**
  - The prober is alone on its own Docker network and joins none of Cloud's (services, data, internal). The network has IPv6 when the server does, from a unique-local subnet NATed out of the server's address.
  - An nftables table of its own on the host (`inet watchlog_prober`, loaded at boot before Docker starts) applies to every protocol, TCP, UDP and ICMP, IPv4 and IPv6. It drops:
    - everything from that network to the host itself, any of its addresses (SSH, the web server, published ports, a resolver), but IPv6 neighbour discovery with the gateway;
    - everything forwarded anywhere but out of the server's uplink, so no other Docker network, whatever its addresses;
    - forwarded IPv4 to private, loopback, link-local (the metadata address), carrier-NAT, documentation, benchmarking, multicast and reserved ranges; forwarded IPv6 to anything but global unicast, and to its documentation, 6to4 and special-purpose blocks (so unique-local, `fd00:ec2::254` included, link-local, multicast, mapped and NAT64);
    - anything new into the network.

    So a bug in the check code still can't reach the database, VictoriaMetrics, the backend's ports, the internal API, other containers, the host, the provider's private network or the metadata service.

  - A check without root runs from that network before every update and every 15 minutes: TCP to each port, UDP (a DNS query) and ICMP to each address, IPv4 and IPv6, a lookup of every container and service name, and the prober's selftest. It stops the prober if anything answers, a name resolves, the selftest fails, or a probe can't tell (each kind must reach a public address).
  - The proof is a VM test that probes each of them by TCP, UDP and ICMP from inside the prober container's network namespace, without and with the rules and after a reboot, with stand-ins for the metadata service, a private neighbour and the IPv6 internet.

### Agent checks

- **The user's network, by their choice:** a monitor checked by an integrations collector (1.15.0 or later) runs from that cluster or server, so it may reach private addresses there, with no address, name or port rules. The same response limits apply. Its monitors come with the collector's config; its results go to `/ingest/v1/uptime/results` with the cluster's token, accepted only for that cluster's own monitors.
- **Nothing more of the host:** the collector reads no Secret or ConfigMap and uses no environment value for uptime, and needs no extra permission or capability; ping uses the same unprivileged ICMP socket.

### Status pages

- **Their own host** (`WATCHLOG_STATUS_URL`, Cloud only, never the dashboard's host). The public routes exist only on that host, matched by its `Host` header. On it, before authentication, any `Cookie` and `Authorization` header is dropped and every other route answers 404, so the API can't be reached through a status page. The status host sets no cookies, and the dashboard's session cookies carry no `Domain`, so browsers never send them there.
- **Nothing to leak, by construction:** a page is built from one snapshot that reads only the shown monitors' states and public names, under the organisation's row-level security, and is checked by a schema that refuses any other field before it is rendered. Never an address, kind, error, cause, cluster, server, workload, log line, organisation id or person. The tests seed all of those and find none of them in the HTML or the JSON.
- **The browser:** `Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`; no inline script or style; `nosniff`; every value escaped; names are plain text without control or direction-changing characters.
- **Logos:** PNG or JPEG only, recognised by their bytes; the header's size is checked before decoding (at most 4,096 pixels a side and 4 million in all, 256 KB a file); decoded in pure JavaScript and stored as a new PNG fitted to 256 × 96, without the uploaded bytes or their metadata. No SVG.
- **Abuse:** every page links "Report this page" to `abuse@watchlog.io`. Staff take a page down by its slug on the internal admin API (the time, their email and the reason are kept); it then answers the same 404 as an unknown slug, and its owner can't switch it back on. Reserved slugs, and any starting with "watchlog", are refused.
- **Load:** 600 requests a minute per address in the backend, a 30 s snapshot cache, and `Cache-Control: public, max-age=30, stale-while-revalidate=60, stale-if-error=86400` for the proxy in front.

### Measurements (1.16.0, ADR-296)

- **The report** is on the dashboard's host at `/measurement/<token>`: a token of 192 random bits, stored only as its SHA-256 and, sealed with the secret key, for staff's "Copy link". A wrong, malformed or ended token answers the same plain 404 as any other path there. Before authentication any `Cookie` and `Authorization` header is dropped; the report sets no cookie, has no script, carries the status pages' Content-Security-Policy, `X-Robots-Tag: noindex, nofollow, noarchive`, the robots meta tag, `Referrer-Policy: no-referrer` and `Cache-Control: no-store`, and is limited to 600 requests a minute per address. It never shows the contact staff wrote down.
- **The claim:** a domain is proven by a TXT record looked up at public resolvers (never the server's own) or by a link, valid 30 minutes and once, sent to an address at the same registrable domain; public email services and public suffixes are refused. The proof is bound to one measurement and expires after 24 hours. Completing needs an Owner or Admin with a verified email, and happens once, under a row lock. Every step is rate-limited per address and per measurement.
- **Data:** the five tables have Row-Level Security on and no policy, so only the owner's connection reads them; the contact's details are deleted when a measurement ends or is claimed, and an ended measurement's checks are deleted from both storage tiers.

## Security checks — 1.32.0 (ADR-348 to ADR-351)

What the Security page needs (SPEC §4.20). The agent only reads and asks; it changes nothing. `WATCHLOG_SECURITY=false` (chart: `security.enabled: false`, which also removes the grant on role bindings) turns all of this off; the page then says so. No capability, mount or permission is new, except the one on role bindings.

**Read on the machine, once a minute:**

| What                      | Where                                                                                                                                                                                                                    | Sent                                                                                                                                                                                                                                                                       |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Listening TCP ports       | `/proc/1/net/tcp`, `tcp6`; on a server also whose they are, as for its services (ADR-209)                                                                                                                                | Port number; whether it is bound to every address, a public one, a private one or only the machine itself, never the address; the service, process group or container behind it (servers); what answers there, from a fixed list of programs; for a container its own port |
| Who connects              | The kernel's change of a socket to "connected" (`inet_sock_set_state`): the listening port and whether the other side is a public address. Without eBPF: the open connections in `/proc/1/net/tcp`, looked at every 15 s | A count for each port and `public` or `private`, and the hour in which a public address last connected. **The address never leaves the kernel, or the agent's memory**                                                                                                     |
| The machine's own cards   | `/proc/1/net/fib_trie`, `if_inet6`, `route`                                                                                                                                                                              | Whether one has a public address, not which                                                                                                                                                                                                                                |
| SSH                       | `/etc/ssh/sshd_config` with the files it includes, and which groups `/etc/group` lists root in                                                                                                                           | The port; whether passwords and root are let in: yes, no, or for some                                                                                                                                                                                                      |
| Firewall                  | `/etc/ufw/`, `/etc/default/ufw`, `/etc/firewalld/`, `/usr/lib/firewalld/`; which firewall services systemd knows (servers)                                                                                               | Which one is on; for each port whether it closes it to strangers. Never a rule                                                                                                                                                                                             |
| Containers                | Docker's inspect, or the Kubernetes API (cluster-agent); the user id of each container's first process in `/proc/<pid>/status`                                                                                           | Whether it is privileged, uses the machine's network, runs as root, holds a container runtime's socket, and which of a fixed list of system folders it may write to: the list's entry, never the path                                                                      |
| System and packages       | `/etc/os-release`, `/run/reboot-required`, Ubuntu Pro's `status.json`, `/var/lib/dpkg/status` or the RPM database, whether a live patching tool is there                                                                 | Distribution, version, running kernel, whether a restart is waiting; of the packages **only those with a hole on the list**: name, installed and fixed version, CVE numbers                                                                                                |
| Ways in, admins (cluster) | Services, Ingresses, pods and role bindings, by the cluster-agent                                                                                                                                                        | Services open to outside: name, type, port, the workloads behind them, whether the address is public, never which; bindings to `cluster-admin`: their name, date and the names of the accounts                                                                             |

**Asked on the machine's own address.** A program that listens for more than the machine itself is asked whether it wants a login. These are the only things ever said to it, never with a password, never to another machine:

| Program                   | The question                                                                                      | What is read of the answer                   |
| ------------------------- | ------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| Redis, Valkey, KeyDB      | `PING`                                                                                            | `PONG`, or that it wants a password          |
| PostgreSQL                | The message a client begins with, for the user and database `postgres`; the connection ends there | The kind of login it asks for                |
| MongoDB                   | `listDatabases` with a filter that no name matches                                                | Whether the command was allowed              |
| Elasticsearch, OpenSearch | `GET /`                                                                                           | The status, and whether it is their greeting |
| Kafka, Redpanda           | A login begun with a method that doesn't exist                                                    | The error's number                           |
| Docker                    | `GET /_ping`                                                                                      | The status, and whether it is Docker         |
| The node's kubelet        | `GET /metrics/resource` on 10250 and on the old read-only port 10255, without a credential        | The status only                              |

They are asked when the port appears or its program restarts, then every 6 hours, and every minute while no login is wanted, so that a closed door is seen soon. A port that usually is one of these programs' is asked whoever holds it, because a forwarder or a proxy may stand in front. MySQL isn't asked: it counts connections that don't log in, and blocks the address after 100.

**Fetched:** the list of holes for the machine's own distribution, from the WatchLog server (`GET /ingest/v1/security-list?os=&version=`, with the agent's token). Packages are compared on the machine.

**Never read:** `/etc/shadow`, private keys, `authorized_keys`, a program's data. **Never sent:** passwords, keys, tokens, environment values, command lines, arguments, the contents or paths of files, the address of anybody who connected, a user name of the machine, the list of installed packages. A test plants a secret in every file and program the checks read, and looks for it in everything the agent sends and logs (`agent/internal/security/planted_test.go`).

**Kept by the backend:** the last report of each machine, the findings (as long as the plan's retention, after they ended) and what is known as normal, to tell what is new: ports and places of images for 90 days after they were last seen, the names of admins for 30. Row-Level Security per organisation; deleted with the cluster or the organisation.

## Agent tokens

- Format `wl_ct_` + 256 random bits; the backend stores only SHA-256 and an 8-character prefix (ADR-025). The value is shown once.
- Rotation: issue a new token, update agents, revoke the old one (ADR-040). Revoked tokens are rejected immediately on the revoking backend.
- Tokens are passed to the agent as an environment variable; the agent never logs them.

## Data sent to the backend

Every 15 s, over HTTPS with `Authorization: Bearer <cluster token>`:

- `POST /ingest/v1/write` (remote_write, snappy): host metrics `watchlog_node_*` (CPU time by mode, CPU count, memory, load, disk I/O bytes per whole disk, network bytes per physical interface, filesystem size/free/avail per local mount; since 1.30.0 also its share of inodes in use and whether it is read-only, disk times, the kernel's stall times, dropped connections and, on a packaged server agent, the share of the connection table in use) and the agent's own `watchlog_agent_*` metrics. Every series carries a `host` label (the host's `/etc/hostname`). Since 1.32.0 also `watchlog_port_connections_total`: the connections each listening port took, by port number and `from` = `public` or `private`, never the address. No process names, command lines, environment variables, file contents or IP addresses.
- `POST /ingest/v1/heartbeat` (JSON): `agent_version`, `mode`, `node` (host name), `capabilities` (`ebpf`; when not enabled or partly enabled, `ebpf_reason` and the code `ebpf_cause`; `cgroup`; the Helm release and chart names the chart passes in, and a Docker agent's own container ID, so the UI can show the exact fix, ADR-107), `series` (count).
- Request header `X-WatchLog-Agent: <host name>` (rate-limit key, ADR-027).

- Container metrics (`watchlog_container_*`): state, health status, restart count, OOM events, start time, CPU seconds (and throttling, CPU limit), memory working set and limit, writable-layer size, block I/O bytes, network bytes, plus `watchlog_docker_info` (Docker version, kernel, OS, architecture). Labels: `host`, `container` (name), `image`, `compose_project`, `compose_service`. Never container IDs, IPs or ports as labels.
- `POST /ingest/v1/objects` (gzipped JSON, when it changes or every 10 minutes, and as a delta of one container right after a `die`, `oom` or `health_status` event): Docker version, OS, kernel and architecture of the host; for each container its ID, name, image, state and status text, health, restart count, exit code, OOM flag, daemon error message (`State.Error`), creation, start and finish time, published ports, Compose project/service and writable-layer size. For containers with a health check: status, failing streak, the last five probes (start, end, exit code, output) and the check configuration (command, interval, timeout, start period, retries). **Never** the container's command line (`Config.Cmd`, `Path`, `Args`), environment variables, labels other than the two Compose labels, mounts or network settings. Since 1.32.0 also the reports `security` and `security-cluster`, below.

### Health check commands and probe output (ADR-047)

The health check command and probe output are written by the image or Compose author and can contain credentials (`curl -u user:pass`, `Authorization:` headers, `?token=`). Before they leave the host, the agent:

- redacts passwords in `user:pass@` URLs and `-u`/`--user` values, `--password`/`--token`/`--secret`-style flags, `password=`/`token=`/`api_key=`-style pairs (query strings, `PGPASSWORD=…`), `mysql -p…` and `redis-cli -a …`, `Authorization`, `X-Api-Key` and `Cookie` header values, AWS access keys, GitHub and Slack tokens and JWTs (`agent/internal/redact`, table-driven tests). User names and shell variable references (`$DB_PASSWORD`) are kept;
- masks email addresses (`***@***`) in probe output and the daemon's error message, not in the command (`agent/internal/redact`, `Output`; ADR-345). IP addresses and names stay;
- folds each probe output and the command onto one line and truncates it to 512 bytes; the daemon error message gets the same treatment.

Redaction is pattern-based and cannot recognise every secret. `WATCHLOG_HEALTH_OUTPUT=false` (or `--health-output=false`) sends probe exit codes and times only, never output; the check command is still sent, redacted. Docker's own `exec_create`/`exec_start` events contain the full health check command; the agent does not subscribe to them (the daemon filters them out).

### Docker socket use

Only these GET requests are possible; the client refuses anything else before sending (ADR-024, tested): `/_ping`, `/version`, `/containers/json` (every interval; with sizes every 10 minutes), `/containers/{id}/json` (only for new containers, after an event for that container, every minute while a container is unhealthy, or every 5 minutes), `/containers/{id}/stats` (not used yet), `/events` (filtered by the daemon to start, die, oom, restart, destroy and health_status) and `/containers/{id}/logs` (only when someone asks for a container's last lines, and only while `WATCHLOG_LOGS` is not `false`, ADR-167).

The inspect response (`/containers/{id}/json`) contains the container's environment variables; Docker has no way to omit them. The agent decodes only the fields it needs (restart count; `State`: status, PID, exit code, OOM flag, error, start and finish time, health; `Config.Healthcheck`; since 1.32.0, for Security, `HostConfig.Privileged`, `HostConfig.NetworkMode` and of each entry of `Mounts` its path and whether it may be written); `Config.Env`, `Config.Cmd`, `Path` and `Args` are never decoded, stored, logged or sent. Of an error answer only Docker's own `message` is kept. Inspect is called as rarely as possible for this reason.

### Container logs on demand (ADR-167)

- **When:** when a user opens a pod's or container's Logs panel, a firing alert's page or problem card (its last error line), or calls the logs route or MCP `get_container_logs`, `explain_alert` or `explain_problem`; and by the backend itself for a cause (below). The backend holds the request in memory; the cluster-agent's leader (Kubernetes) or the host's agent (Docker) long-polls `GET /ingest/v1/logs/requests` and posts the lines to `POST /ingest/v1/logs/{requestId}`. The backend never connects into a cluster.
- **What:** Kubernetes: `GET /api/v1/namespaces/{ns}/pods/{pod}/log` (`container`, `tailLines`, `timestamps`, `previous`, `follow`) through the API server, with `get` on `pods/log` only; no `nodes/proxy`, no host paths. Docker: `GET /containers/{id}/logs?stdout=1&stderr=1&timestamps=1&tail=N` (and `follow=1`), allow-listed and tested like the other calls.
- **Before it leaves:** each line passes through `agent/internal/redact` (the rules above, plus `"password": "…"`-style JSON and YAML fields, and email addresses, ADR-345), is cut at 2 KB, and loses control characters and ANSI escapes. At most 1,000 lines and 512 KB per answer; a follow ends after 5 minutes.
- **For a cause (ADR-338):** when an alert says that something crashed, failed or keeps restarting, the backend reads the last 200 lines of that run through the same path: at most two reads per alert, 10 a minute per organisation, 60 a minute in all, 8 at once. It matches them in memory against fixed patterns (`backend/src/modules/causes/log-lines.ts`) and drops them. Kept with the alert (`alert_states.log_seen`): the pattern's code, whether it was the last error, the object's name, when the run ended, its exit code, and only the facts of `LogFacts`: `port`, `path`, `line`, `name` (of an environment variable), `host`, `table`, `column`, `database`, `module`, `app` (postgres, mysql or redis), `why` (expired, authority or name), `heap` (node, java or php), `limitBytes` and `readOnly`. Each is checked against its own shape, cut short, and dropped when it looks like a token. A path under a home directory is kept without the person's name (`/home/***/app/run.sh`, ADR-345), whatever the agent's version. Never the line, a value or a password. Nothing is read when the Container logs setting is Off or "Owners and Admins only", since every role sees causes, or when logs are off at the agent.
- **Lines are never stored:** not in PostgreSQL, VictoriaMetrics, the agent's buffer, request logs or the MCP call log. An `audit_events` row records who read which container, how many lines and whether it followed, never the lines.
- **Off:** `logs.enabled: false` in the chart removes the `pods/log` grant and sets `WATCHLOG_LOGS=false` on the cluster-agent; on Docker, `WATCHLOG_LOGS=false`. The agent then refuses every request and its heartbeat says logs are off.

## Network

- Outbound: HTTPS 443 to the ingest endpoint only.
- Inbound: `:8080/healthz` and `:8080/metrics` on the pod IP (Phase 1+). Nothing else.

## Alert channel secrets and the secret key (ADR-079)

- Slack webhook URLs, Telegram bot tokens and webhook signing secrets are stored encrypted with AES-256-GCM under `WATCHLOG_SECRET_KEY` (32 bytes). The API never returns them; it shows only that a secret is set.
- The same key encrypts the SMTP password and integration credentials (ADR-133).
- **Rotation:** run `node dist/rotate-secret-key.js` from the backend image with `WATCHLOG_SECRET_KEY_PREVIOUS` (the current key) and `WATCHLOG_SECRET_KEY` (the new one). It re-encrypts alert channel, SMTP, integration and probe secrets and the key check in one transaction, and refuses an old key that isn't this database's. Keep `WATCHLOG_SECRET_KEY_PREVIOUS` set until every backend and worker runs with the new key: they still decrypt with it meanwhile.
- **Back up this key together with the database.** Without it the stored channel secrets cannot be read. The backend and the alert-worker refuse to start when the key is missing or malformed, or when it cannot decrypt what is stored; they never generate a key themselves.
- Compose: set `WATCHLOG_SECRET_KEY` in `.env` (`openssl rand -base64 32`). Helm: the chart generates it once into Secret `<release>-secret-key`, keeps it across upgrades and on `helm uninstall` (`helm.sh/resource-policy: keep`); print it with `kubectl get secret <release>-secret-key -o jsonpath='{.data.key}' | base64 -d`, restore it with `--set secretKey=<key>`.
- The alert-worker (Compose service `alert-worker`, Helm Deployment `<release>-alert-worker`) runs from the backend image as the same non-root user, publishes no port (its `/livez` and `/readyz` on 4081 are for the healthcheck and the probes only) and is the only component that sends alert messages; the backend sends only "send test" messages and calls Telegram's `getMe`. Its outbound connections go to the configured channels: Slack, `api.telegram.org` (or `WATCHLOG_TELEGRAM_API_URL`), the SMTP server and webhook URLs.
- Outbound alert deliveries (Slack, Telegram, webhooks) honour `HTTPS_PROXY`, `HTTP_PROXY` and `NO_PROXY`; the Telegram API base URL can be changed with `WATCHLOG_TELEGRAM_API_URL`. Webhook payloads are signed: `X-WatchLog-Signature: t=<unix>,v1=<HMAC-SHA256 of "<unix>.<body>">`, and `X-WatchLog-Delivery` is an idempotency key (a delivery can repeat after a crash, ADR-074).

## Community server (deploy/docker/compose.yaml)

- Only the web service publishes a port (8080 by default). Caddy in the web image serves the dashboard and forwards `/api/*` to the backend and `/ingest/*` (request bodies capped at 8 MB) for agents. PostgreSQL, VictoriaMetrics and the backend are reachable only on the internal Compose network.
- The PostgreSQL password and the secret key must be set in `.env`; there are no defaults. The first admin is created with a one-time setup code printed in the backend log (or `WATCHLOG_ADMIN_EMAIL`/`WATCHLOG_ADMIN_PASSWORD`).
- Plain HTTP by default: put a TLS-terminating proxy in front for anything beyond a trusted network (session cookies become `Secure` automatically behind HTTPS with `X-Forwarded-Proto`).

## Community server on Kubernetes (deploy/helm/watchlog)

- Backend, web, PostgreSQL (`postgres:16.16-alpine`, pinned by digest, ADR-305) and VictoriaMetrics (official images, ADR-059), plus the agents. Only the web Service is meant to be exposed (port-forward, a LoadBalancer or the optional Ingress); PostgreSQL, VictoriaMetrics and the backend are ClusterIP Services.
- All pods run as non-root with seccomp `RuntimeDefault`, all capabilities dropped and no privilege escalation; backend, web and VictoriaMetrics also with a read-only root filesystem. Backend and web do not mount a ServiceAccount token.
- Generated once and kept on upgrades: the PostgreSQL password (Secret `<release>-postgresql`), the secret key for alert channels (Secret `<release>-secret-key`, also kept on uninstall) and the cluster token of this cluster's agents (Secret `<release>-cluster-token`). The backend stores only the token's SHA-256 hash and registers it after setup (ADR-069); the agents read it from the Secret through the kubelet.
- In-cluster agents push to the backend Service over plain HTTP inside the cluster network; agents of other clusters use the public URL.

## Container images

- Agent: `scratch` with only the static binary, CA certificates and a nonroot user entry; runs as uid 65532 (ADR-020). Backend: distroless Node.js 24, non-root. Web: Caddy, non-root.
- Signing with cosign and dependency scanning (Dependabot, govulncheck, pnpm audit) per SPEC §14. govulncheck, pnpm audit and gitleaks (full history) run in CI; the release workflow signs every image and chart with cosign, keyless (`.github/workflows/release.yml`).
