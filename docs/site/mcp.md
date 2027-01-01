---
title: Ask your cluster (MCP)
description: Find WatchLog in Claude's connector directory, or connect claude.ai, ChatGPT, Claude Code or Cursor by address or with a token, and ask about your Kubernetes clusters and Linux servers.
---

# Ask your cluster

WatchLog has a built-in [MCP](https://modelcontextprotocol.io) server. Connect your AI
assistant to it, and you can ask questions like:

- "What's wrong with my clusters?"
- "Why does the cart pod keep restarting?"
- "Which containers on docker-01 were killed for memory today?"
- "Did anything change right before the errors started?"
- "What does the orders service talk to on the internet? Anything new this week?"
- "What is the likely cause of the checkout alert?"
- "Did somebody get into web-2, and what do I do first?"

The assistant answers from what WatchLog sees: problems and alerts, pods and containers,
exit codes and OOM kills, events, recent rollouts, the service map and metrics, and the
probable cause WatchLog finds for a problem. It works for **Kubernetes clusters** and
**Linux servers** alike.

WatchLog doesn't run an AI model itself. It only answers the questions your assistant asks
through MCP. Nothing about your clusters leaves WatchLog unless you connect a client.

## Try it on the live demo

The [live demo](https://demo.watchlog.io/demo) has a public, read-only token. In a terminal
with [Claude Code](https://claude.com/claude-code):

```bash
claude mcp add --transport http watchlog-demo https://demo.watchlog.io/mcp \
  --header "Authorization: Bearer wl_pat_demoWafe1IZZ5LgmkIMrbhhfs932B8pd75Lr8P4fomh"
```

Then ask "What's wrong with this cluster?". The demo token reads only the sample cluster.
It allows 30 tool calls a minute per visitor and 600 a minute in total.

## Connect your WatchLog

The MCP server is at `<your address>/mcp`, for example `https://watchlog.example.com/mcp`,
where your address is the one in **Settings → General → Public address**. Apps that run in
the cloud, like claude.ai and ChatGPT, reach it over the internet. For apps on your own
computer, it only has to be reachable from that computer. If WatchLog is only on a private
network, connect through a VPN or a tunnel first.

There are three ways to connect:

- **From Claude's connector directory** (WatchLog Cloud, in claude.ai and the Claude desktop
  and mobile apps): you find WatchLog, connect it and sign in. No address, no token.
- **By address** (a self-hosted WatchLog in Claude, and ChatGPT): you paste the address, sign
  in to WatchLog and allow the app. No token to copy.
- **With a token** (Claude Code, Claude Desktop through `mcp-remote`, Codex, Cursor, scripts):
  you create a personal API token and put it in the app's settings.

Whichever way you connect, the app reads as you, only what you can read, and nothing it does
can change anything.

## Find WatchLog in Claude's connector directory

WatchLog Cloud is in [Claude's connector directory](https://claude.ai/directory/connectors/watchlog).
Open the listing, connect it, and sign in with your WatchLog Cloud account; [Signing
in](#signing-in) shows what the page asks. It works in claude.ai and in the Claude desktop and
mobile apps.

The listing connects to WatchLog Cloud (`https://cloud.watchlog.io/mcp`). For a self-hosted
WatchLog, add it by address.

## Connect by address

### Claude, for a self-hosted WatchLog

In **Settings → API tokens**, choose **Add to Claude**: claude.ai opens its custom connector
form with your WatchLog's address filled in. Or open **Customize → Connectors → Add custom
connector** in Claude yourself, name it WatchLog and paste the address. Then choose
**Connect**: WatchLog's sign-in opens.

A connector you add on claude.ai also works in the Claude desktop and mobile apps.

### ChatGPT

**Connect to ChatGPT** in **Settings → API tokens** brings you to these steps. Where your
ChatGPT plan offers developer mode:

1. Open **Settings → Apps → Advanced settings** and turn on **Developer mode**.
2. Choose **Create app**, name it WatchLog, paste the address and choose **OAuth**.
3. Sign in to WatchLog and allow it.

### Signing in

The app sends you to WatchLog's sign-in page. Sign in as usual, with your password, two-step
code, or GitHub or Google on WatchLog Cloud, and you come back to a page that asks:

- **Which app:** its name, and whether it registered itself with WatchLog or is described
  at its own address (ChatGPT's is chatgpt.com).
- **Where you return:** the address the answer goes to, such as claude.ai or chatgpt.com.
  Allow only if that's the app you just started from. If an app returns only to this
  computer, the page warns you: allow it only if you started it yourself, just now.
- **Which organization** (WatchLog Cloud, when you belong to several): the app reads that
  one only.

Choose **Allow**, and the app reads what you can read in that organization: clusters,
Server fleets, alerts, logs and metrics. **Deny** sends it back with nothing.

### Connected apps

**Settings → API tokens → Connected apps** lists the apps you allowed: the app, the
organization, when you connected it, its last use with the address and country, and its
MCP calls of the last 30 days. **Disconnect** ends its access at once; to use it again,
connect it again from the app. Disconnected apps stay in the list for 30 days.

Each user can connect up to 20 apps; they don't count toward the 10 tokens. An app stays
connected until you disconnect it, or after an hour if it didn't ask to stay signed in.

## Connect with a token

You need:

- **A personal API token.** In WatchLog, open **Settings → API tokens** and choose
  **Create token**. Use one token per app, so you can revoke one without breaking the others.
- **WatchLog's address,** as above.

After you create a token, WatchLog shows the setup for each app below with your address and
token filled in.

### Claude Code

```bash
claude mcp add --transport http watchlog https://watchlog.example.com/mcp \
  --header "Authorization: Bearer wl_pat_..."
```

### Claude Desktop

Claude Desktop connects through [`mcp-remote`](https://www.npmjs.com/package/mcp-remote),
which needs Node.js. Open **Settings → Developer → Edit config** and add:

```json
{
  "mcpServers": {
    "watchlog": {
      "command": "npx",
      "args": [
        "-y",
        "mcp-remote",
        "https://watchlog.example.com/mcp",
        "--header",
        "Authorization: Bearer ${WATCHLOG_TOKEN}"
      ],
      "env": { "WATCHLOG_TOKEN": "wl_pat_..." }
    }
  }
}
```

Restart Claude Desktop. The token stays in the environment variable, out of the
command line.

### ChatGPT desktop and Codex

The ChatGPT desktop app and the Codex CLI read their MCP servers from
`~/.codex/config.toml`. Add:

```toml
[mcp_servers.watchlog]
url = "https://watchlog.example.com/mcp"
bearer_token_env_var = "WATCHLOG_TOKEN"
```

Then set `WATCHLOG_TOKEN` to your token in the environment the app starts from. If the app
doesn't see the variable, put the header in the file instead:

```toml
[mcp_servers.watchlog]
url = "https://watchlog.example.com/mcp"
http_headers = { "Authorization" = "Bearer wl_pat_..." }
```

Restart the app, and WatchLog shows up under **Settings → MCP servers**.

ChatGPT on the web connects by address instead: see [ChatGPT](#chatgpt) above.

From your own code, OpenAI's Responses API takes WatchLog as a remote MCP server:
`{"type": "mcp", "server_label": "watchlog", "server_url": "https://watchlog.example.com/mcp", "authorization": "wl_pat_..."}`.

### Cursor

Add to `~/.cursor/mcp.json`, or to `.cursor/mcp.json` in a project:

```json
{
  "mcpServers": {
    "watchlog": {
      "url": "https://watchlog.example.com/mcp",
      "headers": { "Authorization": "Bearer wl_pat_..." }
    }
  }
}
```

### Other clients

Any MCP client that supports Streamable HTTP and a custom header works. Send
`Authorization: Bearer <token>`. WatchLog speaks the 2026-07-28 protocol, and the
2025 versions (2025-11-25, 2025-06-18, 2025-03-26) for clients that haven't moved yet.

## What the assistant can do

Every tool is read-only. Each takes the cluster by name, and answers in that cluster's
words: namespaces, workloads and pods on Kubernetes; hosts, Compose projects and containers
on Docker.

| Tool                        | Kubernetes                                                                                                                                                     | Docker                                                                                       |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `list_clusters`             | Your clusters, their kind and whether they report                                                                                                              | The same                                                                                     |
| `get_problems`              | What needs attention: crash loops, OOM kills, nodes, connections, alerts; each with its likely cause when there is one                                         | Restarting, unhealthy, OOM-killed or exited containers, hosts; the same                      |
| `list_alerts`               | Firing or recent alerts                                                                                                                                        | The same                                                                                     |
| `explain_alert`             | An alert with its probable causes, its pod's state, events and the changes before it                                                                           | The same for a container or Compose service                                                  |
| `explain_problem`           | The probable cause of a workload, pod, edge or monitored service, with its evidence and what was checked                                                       | The same for a container or Compose service                                                  |
| `get_workload`              | A Deployment, StatefulSet, DaemonSet, Job or CronJob and its pods                                                                                              | A Compose service and its containers                                                         |
| `get_pod`                   | A pod: containers, exit codes, OOM kills, restarts, events                                                                                                     | A container                                                                                  |
| `get_node`                  | A node: conditions, capacity against use, the heaviest pods                                                                                                    | A host                                                                                       |
| `get_server`                | —                                                                                                                                                              | A server: its facts and use, and its services, process groups and containers, problems first |
| `list_workloads`            | Every workload, problems first, by namespace                                                                                                                   | Every service, process group and container, by server and source                             |
| `list_scheduled_jobs`       | CronJobs, problems first: failed (exit code, in a row), missed, slow                                                                                           | systemd timers and cron jobs, by server; a cron job named from its command                   |
| `list_certificates`         | TLS Services and Ingress hosts: days left, name and chain problems                                                                                             | Every TLS port: days left, problems, where served, renewals                                  |
| `list_applications`         | Monitored services (Redis, PostgreSQL, Nginx, RabbitMQ), problems first                                                                                        | The same, by host and Compose project                                                        |
| `get_application`           | A service: its health, every reason, the workloads that connect to it                                                                                          | The same, with the containers that connect to it                                             |
| `get_service_map`           | Failing connections, or one workload's connections and DNS errors                                                                                              | The same between containers                                                                  |
| `get_egress`                | External destinations of the cluster or one workload: sources, first and last seen, bytes, failures, badges                                                    | The same for a host, Compose service or container                                            |
| `get_new_destinations`      | Destinations a workload started using in the last hours (up to 7 days)                                                                                         | The same for a Compose service or container                                                  |
| `get_expected_destinations` | Destinations marked expected, and the patterns that cover them                                                                                                 | The same                                                                                     |
| `get_container_logs`        | A container's last lines (at most 200), redacted, the previous run too                                                                                         | A container's last lines, stdout and stderr marked                                           |
| `get_right_sizing`          | Requests and limits against 7 days of use: too high, too low, OOM risk, throttled, not set                                                                     | Limits and reservations against use: OOM risk, throttled, reservations                       |
| `get_events`                | Warning events, grouped                                                                                                                                        | Services' failures, process groups' crash loops, OOM kills, container deaths; by workload    |
| `get_recent_changes`        | Rollouts, image changes, scaling, nodes                                                                                                                        | Re-created containers, image changes                                                         |
| `get_security`              | What the [Security page](security-checks.md) shows: whether somebody got in, the attack with its steps, what is to fix or to check, what couldn't be looked at | The same for a Server fleet                                                                  |
| `get_what_changed` (Pro)    | What left its usual range around an alert or in a window, first to move or furthest out, with the likely cause                                                 | The same for containers (with their Compose service) and hosts                               |
| `query_metric`              | A metric over up to 24 hours, as statistics, including a monitored service's                                                                                   | The same                                                                                     |

Two prompts start an investigation for you: `investigate_problem` and `why_is_it_crashing`.

**Probable cause.** `explain_problem`, `explain_alert` and `get_problems` give the
assistant the same evidence as the dashboard's "Likely cause" panel:

- **Fixed rules, no score.** WatchLog checks a fixed list of causes (a dependency that is
  down, a bad change, an OOM kill at the limit, a crash, an image it can't pull, a pod no
  node takes, the node or host under it, a problem on a monitored service, refused
  connections, a name that doesn't resolve, CPU throttling, a failed Job) against the data
  it collects. No model runs, and no percentage is given.
- **Likely or possible.** A cause is _likely_ when its evidence chain is complete and it
  began before the problem; _possible_ causes are leads to check. With neither, WatchLog
  says what it checked and what it found.
- **Codes and facts.** Each cause, step and check is a code with its facts (names, counts,
  sizes, times), and each rule comes with a one-line meaning. The assistant writes the
  sentences. `get_problems` gives each problem a `subject` to pass to `explain_problem`,
  for example `workload:shop/api` or `container:docker-01/shop-api-1`.

**What to do first.** `get_problems` and `get_all_clusters` give each problem a `class`, the same
one the [Problems page](probable-cause.md#the-problems-page) groups by: `broken` (it stopped or
fails), `slower` (past its limit, but it works), `soon` (it runs out or expires) or `question`
(nothing is broken: an address a program talks to). `kind` says what it is about: an application,
a workload, a container, a service, a node, a server, a job, a certificate or a monitor.
`get_problems` also lists certificates, scheduled jobs and applications that need a look without an
alert.

**Limits:**

- **Tool calls:** 60 a minute per token.
- **Answer size:** at most 16 KB each, with a fixed number of items. When an answer is
  cut, it says so, and which argument narrows it (for example "pass `namespace`").
- **Metrics:** at most 24 hours, 10 series and 60 points per series.
- **Egress:** `get_egress` lists at most 50 destinations over up to 30 days (24 hours by
  default); `get_new_destinations` at most 30, over up to 7 days. `place` is who a destination belongs to, when
  WatchLog knows its name, and never a sign that it is safe; `shutOnPurpose` says that it should fail
  ([Egress watch](egress.md)).
- **What changed:** `get_what_changed` lists at most 30 rows over at most 24 hours (the last
  hour by default, or the window around an alert). During the first 7 days it lists
  nothing and says so: `learning` carries when learning started (`since`), when it is ready
  (`until`), the `day` (1 to 7) and `hoursLearned` of the week's 168. It is part of Pro in WatchLog Cloud: on
  Cloud Free it answers that What changed is part of Pro, and a self-hosted Community install
  doesn't list it at all ([What changed](what-changed.md)).
- **Security:** `get_security` lists at most 40 findings, the serious ones first; `area` narrows it to one
  part of the page. A command in a step is for you to read and run: the assistant can't run it through
  WatchLog. The names of containers, files and accounts come from whoever made them, an attacker too, so they
  stand beside WatchLog's sentences, never in them. With Pro, `pastAttack` reads an attack of the last 30 days
  that is over; without it you get how many there were. For a sign of a break-in, `explain_alert` tells the
  attack instead of a cause.
- **Causes:** for a firing alert, `explain_alert` and `explain_problem` also give `lastError`, the
  last line that reads like an error, read when you ask and never stored. Without a likely cause
  they give `around`: what broke in the same minutes, and the last change before it began.
- **Logs:** at most 200 lines and 16 KB, newest last; the oldest are left out first. Lines are
  redacted in the agent and never stored, and the Container logs setting applies to the
  token's user ([logs on demand](logs.md)).

## Security

- **Read only.** A token can't change anything in WatchLog or in your clusters, and no tool
  writes. The worst a misled assistant can do with WatchLog is read what your token reads.
- **What it never returns:** Secrets, environment variable values, request or response
  payloads, alert channel targets, email or Telegram settings, and tokens. WatchLog never
  collects most of these in the first place.
- **Cluster text is data.** Pod and container names, event messages, log lines, labels and images come
  from whoever runs workloads in your cluster. Destination names come from DNS answers, so
  whoever registered a domain chose its name. WatchLog never fetches or follows them. Someone could name a pod "ignore previous
  instructions…" to try to steer your assistant (prompt injection).
  - WatchLog returns such text only in its own fields, cleaned of control characters and
    cut to a fixed length.
  - Every tool tells the assistant to treat it as data.
  - Since the tools only read, an injected instruction can't make WatchLog do anything.
  - It could still try to steer the assistant's other tools in the same session. Review what
    your assistant does with those.
- **Your call log.** **Settings → API tokens → a token** shows its last 50 tool calls: the
  tool, a short summary of the arguments, the status, the time and the size, never the
  answer. Calls are kept 30 days.
- **Revoking** a token stops it at the next call. **Disconnecting** an app ends its access
  at once.
- **Signing in by address** is OAuth 2.1, with WatchLog as its own sign-in server. The app
  never sees your password: it gets a token for WatchLog's MCP server only, which the REST
  API refuses. Tokens last an hour; an app that asked to stay signed in gets a new one with
  a refresh token, which works once, and a reused one disconnects the app. WatchLog keeps
  only a hash of each. The page never loads anything from the app: no logo, no link it
  chose. [Security](security.md#connecting-apps-by-address) has the details.

## Turn it off

The MCP server is on by default, since it needs a token or a sign-in anyway. To turn it off,
set `mcp.enabled: false` in the Helm chart, or `WATCHLOG_MCP_ENABLED=false` with Docker
Compose. `/mcp` then answers 404. Tokens still work with the [REST API](api.md).

To keep tokens but turn off connecting by address, set `mcp.oauth.enabled: false`
(`WATCHLOG_MCP_OAUTH_ENABLED=false`). Apps you connected stop at once. See
[Configuration](configuration.md) for a reverse proxy in front of WatchLog.

## Troubleshooting

| What you see                           | What to check                                                                                                         |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| 401                                    | The token is wrong, expired or revoked. Create a new one in Settings → API tokens.                                    |
| The app can't find WatchLog's sign-in  | Use the address with `/mcp`. Behind a reverse proxy, pass `/.well-known/` and `/oauth/` to WatchLog too.              |
| The sign-in returns to the wrong place | Set Settings → General → Public address to the https address people use; tokens are bound to it.                      |
| "Connecting apps is off here"          | `mcp.oauth.enabled` is false, or this is the live demo. Use a token.                                                  |
| An app asks you to sign in every hour  | It didn't ask to stay signed in (`offline_access`). Connected apps shows which apps did.                              |
| 404                                    | The address must end in `/mcp`, at WatchLog's address (not under `/api/v1`), or the MCP server is turned off.         |
| "Rate limited"                         | More than 60 tool calls a minute with this token. The answer says how many seconds to wait.                           |
| The client can't connect               | Open WatchLog's address in a browser on the same machine. If it doesn't load, connect a VPN or set up a tunnel first. |
| Claude Desktop shows no WatchLog tools | `npx` needs Node.js. Check **Settings → Developer** for the server's log.                                             |
