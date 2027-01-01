---
title: Security
description: What the WatchLog agent can and cannot access on your nodes and containers, what it sends, how it is secured, and what API tokens and MCP can read.
---

# What the agent can and cannot access

WatchLog's agents are read-only. They never run commands you didn't install, never write to your cluster or hosts, and send data out; nothing connects in.

**Never stored, never sent:** Secrets, ConfigMap data, environment variable values, command lines, request or response payloads, and TLS contents. There is no TLS inspection, ever. Some of what the agent asks for holds such values all the same: [What the agent sees](#what-the-agent-sees) says which, and what becomes of them.

This page summarises [docs/security.md](https://github.com/watchlog-light/watchlog/blob/main/docs/security.md) in the repository, which has every detail and the decision behind it. That document changes in the same pull request as any change to what the agent can access.

## Kubernetes

Two agents with separate permissions:

- **Cluster-agent** (one Deployment) watches the Kubernetes API.
- **Node agent** (a DaemonSet) reads its own node. It never talks to the API server.

### Cluster-agent permissions

| Can read (get, list, watch)                                                                  | Why                                                                                                       |
| -------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| nodes, namespaces, pods, persistentvolumeclaims                                              | Inventory, node and pod views                                                                             |
| deployments, replicasets, statefulsets, daemonsets, jobs, cronjobs, horizontalpodautoscalers | Workload views                                                                                            |
| events                                                                                       | Kubernetes events                                                                                         |
| services, endpointslices                                                                     | Service map: which pods are behind a Service                                                              |
| ingresses                                                                                    | The hosts whose certificates are checked, never a TLS Secret                                              |
| clusterrolebindings, rolebindings (since 1.32)                                               | [Security](security-checks.md): who is a cluster admin. `security.enabled: false` removes this permission |

It can also create TokenReviews, to check that a node agent is who it says, and use a Lease in its own namespace for leader election.

While [logs on demand](logs.md) is on (the default), it can also `get` `pods/log`: it reads a container's last lines through the API server only when someone asks for them, or when an alert says the container crashed ([why](logs.md#what-a-cause-keeps)), redacts them, and keeps no line. `logs.enabled: false` removes that permission.

**No access** to Secrets, ConfigMaps, `nodes/proxy` or PersistentVolumes. Objects are trimmed before they're kept: no environment variables, commands, arguments, probe commands, termination messages or `managedFields`. Annotations are kept only from a short allow-list, such as the deployment revision.

### Node agent

- **Permissions:** `nodes/stats` on its own node's kubelet (`/stats/summary`), nothing else. It doesn't use the container runtime socket or `nodes/proxy`. For [Security](#security-checks) it asks the same kubelet without a login, to see whether strangers are let in.
- **Host access:** read-only mounts of `/proc`, `/sys` and `/`, for host, container and filesystem metrics. No `hostPID`, no `hostNetwork`, read-only root filesystem, seccomp `RuntimeDefault`, no privilege escalation.
- **Capabilities:** with network flows on (the default), the container runs as uid 0 with **every capability dropped except `BPF` and `PERFMON`**. Linux only makes added capabilities effective for uid 0 in Kubernetes. Without `DAC_OVERRIDE`, root still can't write host files, and the mounts are read-only anyway. With `agent.networkFlows.enabled=false` it runs as uid 65532 with no capabilities.
- **Namespace:** it needs the `privileged` PodSecurity level, only because of the read-only hostPath mounts.

## Network flows (eBPF)

The kernel programs read:

- **TCP connections:** destination address and port, local port and state, state changes, retransmits and byte counts. Never the data itself. Counters are added up in the kernel per container, destination and port, and read every 15 seconds.
- **DNS outcomes:** the 12-byte header of DNS responses, for NXDOMAIN, SERVFAIL and timeouts per workload.
- **HTTP requests and responses (plain HTTP/1.x only):** the first 16 bytes of each message, enough to see `GET /` or `HTTP/1.1 503`. The kernel keeps a count per method class and status code, and the response time; the bytes themselves never leave the kernel, so no path, header or body is read or sent. HTTPS is never decrypted and shows as connections only. Turn it off with `agent.networkFlows.http: false`.
- **DNS names of external services:** for a successful DNS response, the agent reads the question and the A, AAAA and CNAME answers. That lets an external edge show `api.stripe.com:443` instead of `104.18.0.0/24:443`. The names stay in agent memory (at most 10,000, for the record's TTL), are never written to disk, and are sent only as that edge's destination name.

Edges carry workload names, never pod IPs. An external destination is a DNS name or a `/24` network. When it is exactly one of the server's own public addresses, the agent says so with a yes, and it sends the network of its public addresses (`/24`, or `/48` for IPv6), never the address itself. [Egress watch](egress.md) keeps a record of those external destinations from these same counts, and reads nothing more. Only [Security](#security-checks) sends an address in full, and only of a program that is out of place.

## Linux servers

Installed with the script or a package (see [Linux servers](servers.md)), the agent is a
systemd unit running as the user `watchlog`, not root, with exactly five capabilities:

| Capability               | Why                                                                                          |
| ------------------------ | -------------------------------------------------------------------------------------------- |
| `CAP_BPF`, `CAP_PERFMON` | Its eBPF programs: network flows, HTTP, process exits, and program starts for Security       |
| `CAP_SYS_PTRACE`         | Other users' `/proc/<pid>/exe`: a process's executable and its releases                      |
| `CAP_DAC_READ_SEARCH`    | Other users' open sockets (listening ports), pm2's files, and the journal for logs on demand |
| `CAP_SYS_RESOURCE`       | eBPF maps on kernels before 5.11 (`RLIMIT_MEMLOCK`)                                          |

The unit adds `NoNewPrivileges`, a read-only system (`ProtectSystem=strict`), private `/tmp`,
`MemoryMax=256M` and the address families it needs. It reads `/proc` (never a process's
`environ`), the cgroups, systemd's unit states over D-Bus, which any user may read, and pm2's
pid and log files in each account's home (only the home field of `/etc/passwd`).
For [Security](#security-checks) it also reads the settings of SSH, `ufw`, `firewalld` and sudo, the
database of installed packages, SSH's lines in the system's log, and which accounts and SSH keys
there are.
Command lines, arguments and process ids never leave the server; a process group
is sent as its derived name, redacted, and the path of a program's file only for
[Security](#security-checks), when the program is out of place. The name of an account leaves it only for
[Security](#what-security-sends-about-people): when somebody logged in, or when an account, its key or
its rights are new. Of a service that can't start, the one path in its unit
file that is missing on the server is sent (its command, folder or mount), so
the cause can name it; the file is looked for, never opened. The token is in `/etc/watchlog/agent.env`, mode 0640,
root and the `watchlog` group. The integrations collector runs with no capability.

The Docker socket is read only when `watchlog` is in the `docker` group, which the script
adds (it says so: that group can control Docker); `--no-docker` leaves it out. Podman has no
`docker` group: the script and the packages give its API socket to the group `watchlog`
through a systemd drop-in (`/etc/systemd/system/podman.socket.d/watchlog.conf`), say the same,
and remove it on uninstall; `--no-docker` (`WATCHLOG_DOCKER=no` for the packages) leaves it out.

### With docker run

The `docker run` agent, and why each setting is there:

| Setting                                                  | Why                                                                                                                                                                                                                                 |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--user 0:65532 --cap-drop ALL` and five `--cap-add`     | `BPF` and `PERFMON` for eBPF, `SYS_PTRACE`, `DAC_READ_SEARCH` and `SYS_RESOURCE` as for the unit above. Every other capability is dropped; no `--privileged`.                                                                       |
| `--security-opt no-new-privileges`                       | No privilege gain through setuid binaries.                                                                                                                                                                                          |
| `-v /var/run/docker.sock:...:ro`                         | Only `/_ping`, `/version`, container list, inspect and stats, `/events`, and a container's logs when someone asks or it crashed (`WATCHLOG_LOGS=false` turns that off) are called. The client refuses anything else before sending. |
| `-v /proc`, `/sys`, `/` read-only                        | Host and container metrics, filesystem usage.                                                                                                                                                                                       |
| `--pid host --cgroupns host`, the D-Bus socket read-only | So the mounted `/proc` and cgroups describe the host, and systemd's units can be read, not only the agent's container.                                                                                                              |
| volume `watchlog-agent-state`                            | Buffer while the server is unreachable.                                                                                                                                                                                             |

Docker's inspect response contains a container's environment variables. The agent never decodes, stores, logs or sends them, nor the command line ([what the agent sees](#what-the-agent-sees)).

Health-check commands and probe output can contain credentials. The agent redacts passwords, tokens, auth headers and keys before sending, masks email addresses in the output, folds it to one line of at most 512 bytes, and `WATCHLOG_HEALTH_OUTPUT=false` turns output off entirely.

## Security checks

Since 1.32, the [Security page](security-checks.md) says what an attacker would use, since 1.33 who
logged in and what changed, and since 1.34 what programs do that they shouldn't. The agent needs no new
capability or mount for it, and only reads:

- **Read on your server or node:** which TCP ports listen; the settings of SSH, `ufw`, `firewalld`
  and sudo; how containers are set up; the system's version and its installed packages; SSH's lines
  in the system's log; accounts, groups and `authorized_keys`; cron jobs, what starts with the
  machine, kernel modules, DNS servers, and the checksums of the system's core programs.
- **Seen in the kernel (eBPF):** which programs start, from which file, and who started them; whom they connect
  to; and whether they open a file with passwords or keys, empty a log or step out of a container. Almost
  all of it is dropped in the kernel at once: only what is out of place goes on. Of a program's command line the
  agent looks at the first word only, to see whether it calls itself a part of Linux, and sends nothing of
  it. **What a program sends and what is in a file are never read, and its environment is never stored or sent.**
- **Asked, on the machine itself only:** Redis, PostgreSQL, MongoDB, Elasticsearch, Kafka, Docker
  and the kubelet, whether they want a login. The agent never tries a password and never asks
  another machine.
- **Sent:** the ports and what stands behind them, how many connections came from outside, whether
  SSH takes passwords, what a container may do, the packages that have a hole attackers use, what is
  new on the machine, and from a cluster the names of its cluster admins. Of a program that is out of place:
  the path of its file without the home directory's name, the container, service or login it runs in, since
  when, how much CPU it uses, and the addresses it talks to.
- **Never sent:** passwords, keys, tokens, command lines, process numbers, the contents of files, which
  other programs run, who connected to your ports, or the list of your packages.

### What Security sends about people

Until 1.32 no name of an account and no full address of a visitor ever left a server. Since 1.33
these do, because "who got in?" has no other answer:

| What                                                                                    | When                                                       | Kept for                                        |
| --------------------------------------------------------------------------------------- | ---------------------------------------------------------- | ----------------------------------------------- |
| An account's name, the address it logged in from, the time, and the way (key, password) | somebody logged in over SSH                                | 30 days after the account's last login          |
| An account's name                                                                       | the account, one of its SSH keys or its admin right is new | as long as the finding                          |
| The address of somebody who was turned away, and how often                              | wrong passwords; the 20 busiest addresses of an hour       | 1 day                                           |
| The name they tried                                                                     | only if it is one of 64 that everybody tries, like `root`  | 1 day; any other is only "another name"         |
| The words of a message: the account and the address                                     | a sign of a break-in was found                             | with its alert, 90 days after the alert is over |
| The addresses a program talks to, the login it was started in                           | the program is out of place (since 1.34)                   | as long as the finding                          |
| All of the above that belongs to an attack                                              | [Someone is inside](security-checks.md#someone-is-inside)  | while it is on, and 30 days after it is over    |

A finding is kept as long as your plan keeps history, counted from its end. Everything goes with the
cluster or the organisation when you delete it. In a public demo the last part of every address is left
out.

`WATCHLOG_SECURITY=false` turns it off on a server, `security.enabled: false` in a cluster.
[docs/security.md](https://github.com/watchlog-light/watchlog/blob/main/docs/security.md#security-checks--since-1320-adr-348-to-adr-358)
lists every file and every question.

## Container logs on demand

The last lines of a container's log, when someone opens its Logs panel or asks through the API or MCP. See [Container logs on demand](logs.md).

- **Redacted in the agent.** Each line is redacted like health check output before it leaves your cluster or host: passwords, tokens, keys and email addresses are masked. It is cut at 2 KB, with control characters removed. IP addresses and names stay.
- **Never stored.** Lines pass through the server to the reader and are gone: not in the database, the metrics store, the agent's buffer, request logs or the MCP call log.
- **Also read for a cause.** When something crashes, fails or keeps restarting, WatchLog reads its last lines at most twice per alert to say why. It keeps which known failure it was and a few facts from a fixed list, such as a port, a file's path (without the person's name in a home directory) or a variable's name. It never keeps the line, a value or a password. [The whole list](logs.md#what-a-cause-keeps).
- **Who:** every role by default; Owners and Admins can limit it to themselves or turn it off in Settings. Every read is audited (who, which container, how many lines), never the lines.
- **Off for an installation:** `logs.enabled: false` (Helm) or `WATCHLOG_LOGS=false` (Docker). The agent then refuses every request.

## Integrations collector (Applications)

Services you monitor on the Applications page (Redis, PostgreSQL, Nginx, RabbitMQ) are read by a separate collector, never by the node agent, which still reads no secrets.

- **Read-only by construction.** It runs a fixed list of statements and commands for each kind of service, written in the code. Nothing the server sends is ever executed. The users WatchLog asks you to create get monitoring roles only, such as PostgreSQL's `pg_monitor`, which reads statistics, never table data.
- **Kubernetes:** one Deployment per cluster, as uid 65532 with every capability dropped and a read-only root filesystem. It has no ClusterRole. It reads a Secret only if you name one, and only after you grant its ServiceAccount that one Secret. WatchLog shows the exact `kubectl create role … --resource-name` command.
- **Docker:** one container on each host that runs a monitored service, started with:

  | Setting                                              | Why                                                                                                                                             |
  | ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
  | `--network host`                                     | It reaches each container at its address on the host's bridge networks, without joining them.                                                   |
  | `--user 0:0 --cap-drop ALL`                          | It reads root-owned `0600` files under `/etc/watchlog/secrets/` when you keep a password there. Every capability is dropped; no `--privileged`. |
  | `--read-only --tmpfs /var/lib/watchlog-integrations` | Nothing is written outside a small buffer in memory.                                                                                            |
  | `--security-opt no-new-privileges`                   | No privilege gain through setuid binaries.                                                                                                      |

  It mounts no Docker socket and no host filesystem other than that secrets directory, read-only.
  The command WatchLog shows takes the token and the WatchLog address from the agent already
  running on that host (`docker inspect watchlog-agent`), so it reports where the agent does;
  no token is shown on screen.

- **Credentials:** a password WatchLog generates or you type in is stored encrypted with AES-256-GCM under the same key as alert channel secrets, tied to that one service: copied to another, it can't be decrypted. The API never returns it; the generated password appears once, inside the command you run to create the user. Only the collector of that service's cluster receives it, over TLS, and keeps it in memory. Who set or changed a credential, and when, is recorded, never the value.
- **Or keep the password yourself:** in a Kubernetes Secret, which the collector may read only after you run the two `kubectl create role/rolebinding` lines WatchLog shows for that one Secret; or in a file under `/etc/watchlog/secrets/` on the Docker host. WatchLog then stores only the name.
- **Least privilege, checked:** the user WatchLog creates gets monitoring rights only (PostgreSQL's `pg_monitor`; a Redis ACL of read-only commands). If you use an existing user that can do more, such as a superuser, the connect drawer says so.
- **Push only:** like the agents, the collector connects out to your WatchLog server. The server never connects into your cluster or hosts.

## What the agent sees

WatchLog never stores, logs or sends environment values. Some of the answers the agent gets hold them all the same.

**What passes through the agent's memory and is dropped:**

- **Docker:** the answer to an inspect lists a container's environment variables, and Docker has no way to leave them out. The agent reads that answer into fields that have no place for them, so they are only ever in the answer as it came, until its memory is used again.
- **Kubernetes:** the API server sends whole objects. A value written out in a container's spec (`env: value:`), in kubectl's copy of the manifest (the last-applied annotation) or in a command that `--record` wrote down comes with them. Since 1.30.3 the cluster-agent reads them the same way as Docker's answer. Before that, they were read with the object and dropped before it was kept, except a recorded command, which stayed in the agent's memory and went no further.
- **systemd:** nothing since 1.30.2, which asks for each property of a service by its name, and never for its environment. Agents from 0.9.0 to 1.30.1 get the values that a unit file sets with `Environment=`, and drop them: [update them](servers.md#update-the-agents).
- **Files read for something else:** crontabs, and the configuration of supervisord and PHP-FPM, may have lines that set a variable. The agent reads such a line and skips it.

**What it never reads:**

- **Secrets and ConfigMaps.** The agents have no access to them. A value that a pod takes from one is only a reference in the pod's spec. The [integrations collector](#integrations-collector-applications) reads a Secret only if you name one, and only after you grant it that one Secret.
- **A process's `environ`** in `/proc`, on a server or a node.
- **The environment files** a service names (`EnvironmentFile=`).
- **Encrypted traffic.** HTTPS is never decrypted.

## What is sent, and how

- **Every 15 seconds over HTTPS:** metrics (CPU, memory, disk, network; container and pod resource use; connection counts), heartbeats (agent version, mode, node name and whether eBPF runs, with the reason if not), and object summaries (names, states, restart and exit reasons).
- **No** IP addresses as labels, process names, file contents or payloads.
- **Agent tokens:** `wl_ct_` plus 256 random bits. The server stores only a SHA-256 hash; you can rotate tokens and revoke them at once.
- **Network:** agents connect out to your WatchLog server only.

## The server

- **Secrets at rest:** alert channel secrets (Slack webhooks, Telegram tokens, webhook signing secrets), the email server password and service credentials are encrypted with AES-256-GCM under a key you keep. The API never returns them. You can rotate the key without downtime (see [Configuration](configuration.md#rotating-the-secret-key)).
- **Passwords:** hashed with argon2id. Sessions use secure cookies behind HTTPS, with CSRF protection and rate-limited sign-in.
- **Containers:** all server containers run as non-root with every capability dropped.
- **Images:** the agent image is `FROM scratch` with one static binary.
- **Signing:** release images and charts are signed with cosign (keyless). How to verify is in each release's notes.

## Users and roles

- **Three roles.** Viewers see everything and change nothing: no settings, rules, integrations or silences; they can make personal read-only API tokens. Admins run the clusters: rules, channels, silences, services and their credentials, and they invite and manage Admins and Viewers. There is one Owner, who can also hand ownership to an Admin and delete clusters.
- **Enforced by the server.** Every route that changes something names the roles it allows, and a test fails if one doesn't. The dashboard shows locked controls to Viewers with the reason; the server refuses the same change.
- **Invites and password resets are links.** An invite works once, for 7 days; a password reset works once, for an hour. The server keeps only a SHA-256 hash of each token (and, while an invite is pending, an encrypted copy so it can be copied again). With email set up they are also sent by email; without it you share the link yourself.
- **Resetting signs out everywhere.** The old password keeps working until a new one is set; setting it ends every session of that account.
- **Removing a user** signs them out and revokes their API tokens at once. What they set up stays.
- **Locked out?** The Owner can print a reset link inside the backend container with `watchlog admin reset-password` (see [Configuration](configuration.md#a-locked-out-owner)). Anyone who can run a command there already controls the install.
- **Audit:** invites, role changes, reset links (including from the command line), removals and the ownership handover are logged with who, when and from which address, shown to Owners and Admins. Never a token or a password. Log reads are recorded too, without the lines.

## API tokens and MCP

- **Personal API tokens** (Settings → API tokens) are `wl_pat_` plus 256 random bits. The server keeps only a SHA-256 hash. The value is shown once, when you create the token.
- **Read only:** a token reads only the documented [REST API](api.md) routes and the [MCP server](mcp.md), and only what its user can see. It can't change anything: no setting, rule, channel or cluster.
- **Container logs:** a token reads them with its user's role, if the Container logs setting allows that role. They are redacted in the agent and never stored.
- **Never returned to a token:** Secrets, environment values, payloads, alert channel targets, email and Telegram settings, other tokens, and the error text of a failed alert delivery, which can name your mail server or part of a webhook address.
- **Expiry and revocation:** tokens expire after 30 days, 90 days or a year, or never if you choose. You get an email 7 days before. Revoking stops a token at the next request.
- **Each token's history:** when it was created, its first use, use from a new address, and its expiry or revocation.
- **MCP call log:** each tool call's tool, a short argument summary, status, time and answer size, never the answer itself. Kept 30 days.
- **Limits:** 300 requests and 60 tool calls a minute per token.
- **Prompt injection:** names and messages from your cluster reach an AI assistant only as data, in their own fields, cleaned and cut to a fixed length. Since every tool only reads, an injected instruction can't make WatchLog do anything. See [Ask your cluster](mcp.md#security).
- **Turning MCP off:** set `mcp.enabled: false` (Helm) or `WATCHLOG_MCP_ENABLED=false` (Compose). Apps can also connect by address, without a token: see below.

## Connecting apps by address

Apps such as claude.ai and ChatGPT connect to the MCP server with its address and a sign-in
(OAuth 2.1). WatchLog is its own sign-in server: no outside identity provider is involved.

- **The app never sees your password.** You sign in on WatchLog's own page, as usual, and
  allow the app there. The page shows the app's name as plain text, how WatchLog knows it,
  and the address it returns to, and warns when that address is on your own computer. It
  loads nothing from the app: no logo, no page of the app's choosing.
- **What it gets:** exactly what a read-only API token of yours gets, in the one organization
  you chose: the same routes, limits (300 requests and 60 tool calls a minute), redaction and
  call log. It can't change anything.
- **Tokens:** opaque random values (256 bits); the server keeps only a SHA-256 hash. Access
  tokens last an hour and are bound to this WatchLog's MCP address (RFC 8707): the REST API
  refuses them. An app that asks to stay signed in gets a refresh token, which works once; a
  refresh token or sign-in code used twice disconnects the app (it was copied). Sign-in codes
  last 60 seconds.
- **The sign-in itself:** PKCE (S256) is required, so a stolen code is useless; each answer
  carries the app's `state` and WatchLog's address (`iss`, RFC 9207); the address an app
  returns to must match one it registered exactly (any port on this computer, RFC 8252).
  Until the app and its return address check out, nothing is sent back to it.
- **Apps WatchLog learns about:** an app either registers itself (RFC 7591; 20 an hour per
  address, deleted after 30 days if never used) or names a document at its own https
  address, which WatchLog fetches through the same guard as other outgoing requests: no
  private or internal addresses, 5 seconds, 64 KB.
- **Connected apps** (Settings → API tokens): each app, its organization and last use;
  **Disconnect** ends it at once. Removing a user, or their membership in the organization,
  ends their apps too. At most 20 per user.
- **Turning it off:** `mcp.oauth.enabled: false` (Helm) or `WATCHLOG_MCP_OAUTH_ENABLED=false`
  (Compose). The live demo has it off and keeps its public token.

## Uptime checks and status pages

In WatchLog Cloud, [Uptime](uptime.md) checks addresses you type, and a
[status page](status-pages.md) shows them in public. Both treat what they handle as hostile:

- **WatchLog Cloud's checker** checks public addresses only, after every DNS answer and every
  redirect (at most 3), and connects to the exact address it checked; no private, loopback,
  link-local, CGNAT, multicast or cloud metadata address, and none of WatchLog's own. It runs
  alone in its own container and network, with a firewall on the host that drops anything it
  sends to WatchLog's server or other networks.
- **Both checkers** (WatchLog Cloud's and your own agent's) read at most 1 MB of a page, only for
  a keyword, and never store a body. Your agent's checks run inside your network by your choice,
  with no extra permission, read no Secret or ConfigMap, and use no environment value.
- **Status pages** have their own host, which serves nothing else, sets no cookies and never
  receives your sign-in. A page is built from a fixed list of fields: never an address, error,
  cause or cluster, server or workload name.

## Reporting a vulnerability

Please report privately. See [SECURITY.md](https://github.com/watchlog-light/watchlog/blob/main/SECURITY.md).
