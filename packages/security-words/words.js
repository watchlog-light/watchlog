// SPDX-License-Identifier: AGPL-3.0-only
// The words of the Security page: the dashboard merges them into its messages (`security.*`),
// the backend's messages and MCP render the same templates. Written in the part of vue-i18n's
// format that cause-words' renderTemplate knows: `{name}`, forms split by `|`, no `@`.
// What a template claims is a stored fact; what WatchLog can't know is said so.

export const SECURITY_WORDS = {
  area: {
    ports: 'Open ports',
    containers: 'Containers',
    updates: 'Updates',
  },
  // What answers on a port (the agent's fixed list of kinds).
  kind: {
    ssh: 'SSH',
    web: 'Website',
    redis: 'Redis',
    postgres: 'PostgreSQL',
    mysql: 'MySQL',
    mongodb: 'MongoDB',
    elasticsearch: 'Elasticsearch',
    kafka: 'Kafka',
    rabbitmq: 'RabbitMQ',
    memcached: 'Memcached',
    docker: 'Docker',
    kubelet: 'kubelet',
    'kube-api': 'API server',
    etcd: 'etcd',
    admin_adminer: 'Adminer',
    admin_cockpit: 'Cockpit',
    admin_jenkins: 'Jenkins',
    'admin_kafka-ui': 'Kafka UI',
    admin_kibana: 'Kibana',
    'admin_kubernetes-dashboard': 'Kubernetes Dashboard',
    'admin_mongo-express': 'mongo-express',
    'admin_opensearch-dashboards': 'OpenSearch Dashboards',
    admin_pgadmin: 'pgAdmin',
    admin_phpmyadmin: 'phpMyAdmin',
    admin_portainer: 'Portainer',
    admin_rabbitmq: 'RabbitMQ management',
    'admin_redis-commander': 'Redis Commander',
    admin_redisinsight: 'Redis Insight',
    admin_webmin: 'Webmin',
  },
  // The check itself, in a list: what it looks for.
  check: {
    docker_api_open: 'Docker open to other machines',
    redis_open: 'Redis without a password',
    postgres_open: 'PostgreSQL open to the internet',
    mysql_open: 'MySQL open to the internet',
    mongodb_open: 'MongoDB without a login',
    kafka_es_open: 'Kafka or Elasticsearch without a login',
    ssh_password: 'SSH with passwords',
    ssh_root: 'root with a password over SSH',
    admin_page_open: 'Admin pages open to the internet',
    kube_api_open: 'A kubelet that answers strangers',
    service_db_public: 'Databases behind a public service',
    port_new: 'New open ports',
    firewall_off: 'Servers without a firewall',
    container_privileged: 'Containers with full power',
    container_docker_socket: 'Containers that control Docker',
    container_host_disk: "Containers that can change their {machine}'s disk",
    container_root: 'Containers that run as root',
    cluster_admin_new: 'New cluster admins',
    image_unknown_source: 'Images from new places',
    pod_host_network: "Containers on their {machine}'s own network",
    kernel_exploited: 'Kernel holes attackers use',
    package_exploited: 'Package holes attackers use',
    reboot_pending: 'Fixes waiting for a restart',
    os_end_of_life: 'Linux versions without updates',
  },
  // A finding's title, by row (rowsOf's `id`, with `_` for its `:`).
  title: {
    docker_api_open: 'Docker takes orders from anyone',
    redis_open: 'Redis has no password',
    postgres_open_login: 'PostgreSQL lets anyone in',
    postgres_open_public: 'PostgreSQL faces the internet',
    mysql_open: 'MySQL faces the internet',
    mongodb_open: 'MongoDB has no login',
    kafka_es_open_kafka: 'Kafka has no login',
    kafka_es_open_elasticsearch: 'Elasticsearch has no login',
    ssh_password: 'SSH accepts passwords',
    ssh_root: 'root can log in with a password',
    admin_page_open: 'An admin page faces the internet | Admin pages face the internet',
    kube_api_open: 'The kubelet answers strangers',
    service_db_public:
      'A Kubernetes service puts a database online | Kubernetes services put databases online',
    port_new: 'A new port is open | New ports are open',
    firewall_off: 'We see no firewall',
    container_privileged:
      'A container has full power over its {machine} | Containers have full power over their {machine}',
    container_docker_socket: 'A container controls {runtime} | Containers control {runtime}',
    container_host_disk:
      "A container can change its {machine}'s disk | Containers can change their {machine}'s disk",
    container_root: 'A container runs as root | Containers run as root',
    cluster_admin_new_new: 'Someone became cluster admin',
    cluster_admin_new_namespace: 'Someone became admin of a namespace',
    cluster_admin_new_anyone: 'Anyone can control the cluster',
    image_unknown_source: 'An image comes from a new place | Images come from new places',
    pod_host_network:
      "A container uses its {machine}'s own network | Containers use their {machine}'s own network",
    kernel_exploited: 'The kernel has a hole attackers use',
    package_exploited: 'A package has a hole attackers use | Packages have holes attackers use',
    reboot_pending: 'A fix is waiting for a restart',
    os_end_of_life: 'This Linux gets no more updates',
  },
  // Where: servers and nodes, things on them, things in a namespace.
  list: {
    two: '{a} and {b}',
    three: '{a}, {b} and {c}',
    more: '{a}, {b} and {rest} more',
  },
  on: {
    names: 'On {names}',
    all: 'On all {n} {machine}s',
    both: 'On both {machine}s',
    on: '{names} on {node}',
    in: '{names} in the namespace {namespace}',
    names_only: '{names}',
    on_all: '{names} on all {n} {machine}s',
    on_both: '{names} on both {machine}s',
    containers: '{n} containers on {m} [[server/servers]]',
    workloads: '{n} workloads in {m} [[namespace/namespaces]]',
    namespaces: 'In the namespace {names} | In the namespaces {names}',
    projects: 'In the project {names} | In the projects {names}',
  },
  machine: {
    servers: 'server',
    kubernetes: 'node',
  },
  runtime: {
    docker: 'Docker',
    containerd: 'containerd',
    crio: 'CRI-O',
    podman: 'Podman',
  },
  // What the row adds after "where".
  line: {
    reached: 'The internet reaches it. | The internet reaches them.',
    open: 'It is open to every network the firewall lets in. | They are open to every network the firewall lets in.',
    reached_port: 'The internet reaches port {port}.',
    open_port: 'Port {port} is open to every network the firewall lets in.',
    reached_some: 'The internet reaches {some} of them.',
    usual: 'We know it only by its usual port. | We know them only by their usual ports.',
    usual_some: 'We know {some} of them only by their usual port.',
    keys_only: 'Allow only keys.',
    ssh_some: 'Some users may log in with a password.',
    root: 'If root has a password, anyone can try to guess it.',
    kubelet_anonymous: 'Whoever reaches port 10250 can run commands in every pod there.',
    kubelet_readonly: 'Port 10255 tells anyone what runs there.',
    service_yes: 'The internet can reach it. | The internet can reach them.',
    service_some: 'The internet can reach {some} of them.',
    service_open: 'They are open on every node.',
    service_nodeport: 'Port {nodePort} is open on every node.',
    service_ingress: 'An Ingress leads to it.',
    port_new_by: 'Port {port}, by {name}, since {since}. Is it yours?',
    port_new: 'Port {port}, since {since}. Is it yours?',
    ports_new: 'Are they yours?',
    firewall: "One at your provider can't be seen from here.",
    whole_machine:
      'Whoever gets into it has the whole {machine}. | Whoever gets into one has its whole {machine}.',
    folders: 'It can change {folders}.',
    folders_many: 'Whoever gets into one can change its {machine}.',
    admin_new: '{names}, since {since}. It can do anything in the cluster.',
    admins_new: '{names}. They can do anything in the cluster.',
    admin_new_in: '{names}, since {since}. It can do anything in the namespace {namespace}.',
    admins_new_in:
      '{names}, in the namespace {namespaces}. | {names}, in the namespaces {namespaces}.',
    admin_anyone: '{names}. Whoever reaches the API server can do anything, without a login.',
    admin_anyone_login: '{names}. Any login is enough to do anything, even one of a pod.',
    image_new: 'From {source}, which nothing here used before.',
    images_new: 'Nothing here used these places before.',
    host_network:
      "It sees the {machine}'s own traffic and can open any port. | They see the {machine}'s own traffic and can open any port.",
    cve: 'Attackers use {cve}.',
    cves: 'Attackers use {n} holes in it, such as {cve}.',
    cves_many: 'Attackers use {n} holes in them, such as {cve}.',
    restart_kernel: 'The old kernel is still running.',
    restart_asked: 'An update only counts after a restart.',
    os_ended: 'Updates for {os} ended on {date}.',
    os_ended_paid: 'Updates for {os} ended on {date}, unless you pay for longer ones.',
    os_ended_many: 'Updates for {names} have ended.',
  },
  // A lane of the page: a port, what stands there and who came. By the finding's row
  // (rowsOf's `id`, with `_` for its `:`), else by the lane's own state.
  lane: {
    at: '{name} {port}',
    port: 'Port {port}',
    docker_api_open: 'takes orders from anyone',
    redis_open: 'no password',
    postgres_open_login: 'no password',
    postgres_open_public: 'faces the internet',
    mysql_open: 'faces the internet',
    mongodb_open: 'no login',
    kafka_es_open_kafka: 'no login',
    kafka_es_open_elasticsearch: 'no login',
    ssh_password: 'accepts passwords',
    ssh_root: 'root with a password',
    admin_page_open: 'faces the internet',
    kube_api_open: 'answers strangers',
    service_db_public: 'should be closed',
    port_new: 'new',
    web: 'open on purpose',
    key: 'only with a key',
    login: 'needs a login',
    open: 'open',
    closed: 'closed',
  },
  // Whom a lane leads to, and who came.
  target: {
    all: 'All {machine}s',
    both: 'Both {machine}s',
    some: '{n} {machine}s',
    more: '{name} and {n} more',
    visitors: 'your visitors',
    reached: 'visited from outside',
    unseen: 'no stranger seen',
    local: 'only the {machine} itself',
    private: 'only your own network',
    shut: 'by the firewall',
    limited: 'only some networks',
  },
  // Where a step is done.
  where: {
    here: 'Run this on {names}',
    each: 'Run this on each {machine}',
    kubectl: 'Run this where you use kubectl',
    own: 'Run this on your own computer',
  },
  // What to do, one sentence or two before each command.
  step: {
    docker_block: 'This keeps strangers out at once, until the next restart.',
    docker_settings:
      "Then take the port out of Docker's settings and restart Docker. This shows where it is set: a line with tcp://.",
    docker_look: "Somebody may have used it already. Look for containers you don't know.",
    redis_password: 'Give it a password, then give the same password to your apps.',
    redis_container:
      'Start it with a password: add --requirepass to its command, then give the same password to your apps.',
    publish_local:
      'If only this server uses it, publish its port for this server only: write 127.0.0.1:{port}:{inside} for the port in the Compose file or in docker run.',
    listen_local: 'If only this server uses it, let it listen here only.',
    postgres_trust:
      "Its pg_hba.conf lets people in without a password. This shows the lines: change trust to scram-sha-256 where the address isn't this server's own, then reload PostgreSQL.",
    postgres_trust_container:
      'Its pg_hba.conf lets people in without a password: change trust to scram-sha-256 there, take POSTGRES_HOST_AUTH_METHOD=trust out of its settings, and start it again.',
    postgres_local:
      'If only this server uses it, let it listen here only. PostgreSQL restarts with this.',
    mysql_local:
      'If only this server uses it, set bind-address to 127.0.0.1 and restart it. This shows where it is set.',
    others: 'If other machines need it, let your firewall open port {port} to them only.',
    node_who:
      'This shows what listens there: a program of the node, or one in a pod that uses its network.',
    node_only:
      'If it is a pod, take hostNetwork: true out of it and reach it through a Service. If it is a program of the node, let it listen on 127.0.0.1 only.',
    mongodb_login:
      'Make an admin user, then set authorization: enabled under security: in /etc/mongod.conf and restart it.',
    mongodb_container:
      'Start it with MONGO_INITDB_ROOT_USERNAME and MONGO_INITDB_ROOT_PASSWORD on an empty data folder, or make an admin user in it and start it with --auth.',
    elasticsearch_login:
      'Turn its security on (xpack.security.enabled: true in elasticsearch.yml), restart it and set the passwords.',
    kafka_login:
      'Turn SASL on for this port in its listeners, or let only your own network reach it.',
    ssh_keys: 'First check that you can log in with your key, or you lock yourself out.',
    ssh_main:
      'First check that you can log in with your key, or you lock yourself out. Then set PasswordAuthentication no and KbdInteractiveAuthentication no in /etc/ssh/sshd_config, above any Match line, and reload it.',
    ssh_match:
      'Some users may still use a password. This shows the lines that allow it: they come after a Match line.',
    root_keys:
      'First check that you can log in as your own user and use sudo, or you lock yourself out.',
    root_main:
      'First check that you can log in as your own user and use sudo. Then set PermitRootLogin prohibit-password in /etc/ssh/sshd_config, above any Match line, and reload it.',
    admin_container:
      'Publish its port for this server only: write 127.0.0.1:{port}:{inside} for the port in the Compose file or in docker run.',
    admin_service: 'Let it listen on this server only (127.0.0.1).',
    admin_tunnel: 'Then open it through SSH: run this, and go to http://localhost:{port}.',
    admin_cluster:
      'Take it off the internet: your team opens it with kubectl port-forward instead.',
    admin_forward: 'Then open it like this, and go to http://localhost:8080.',
    ingress_rule: 'Take it out of the Ingress, or put a login in front of it.',
    kubelet:
      "In /var/lib/kubelet/config.yaml set enabled: false under authentication: anonymous:, and readOnlyPort: 0, then restart the kubelet. On a managed cluster this is in the node pool's settings.",
    service_cluster_ip: 'Your apps inside the cluster still reach it after this.',
    service_source: 'If Helm or Argo CD made it, change it there too, or it comes back.',
    host_port:
      'Take hostPort out of its pod: apps inside the cluster reach it through its Service.',
    external_ip: 'Take externalIPs out of the Service.',
    port_who:
      'This shows what listens there. If it is yours, there is nothing to do: after 7 days it counts as known.',
    port_who_container:
      'This shows the container. If it is yours, there is nothing to do: after 7 days it counts as known.',
    port_who_cluster:
      'This shows where it leads. If it is yours, there is nothing to do: after 7 days it counts as known.',
    firewall_ufw: 'Open only what you need: this keeps SSH and your open website ports.',
    firewall_ufw_install:
      'Debian comes without one. This installs ufw and keeps SSH and your open website ports.',
    firewall_firewalld: 'Open only what you need: this keeps SSH and your open website ports.',
    firewall_words:
      'Turn on the firewall of your Linux, and open only what you need. Open SSH first, or you lock yourself out.',
    firewall_closes:
      'It closes port {ports} to other machines. If somebody needs it, add it first. | It closes the ports {ports} to other machines. Add the ones somebody needs first.',
    firewall_closes_many:
      'It closes {n} other open ports to other machines, such as {ports}. Add the ones somebody needs first.',
    firewall_docker: "It doesn't cover ports that Docker publishes: publish those for 127.0.0.1.",
    privileged_compose:
      'Take privileged: true out of its Compose file (or --privileged out of docker run) and start it again. If it needs one power, give it only that one with cap_add.',
    privileged_cluster:
      'Try it in a test cluster first: if it needs one power, give it only that one under capabilities.',
    privileged_words:
      'Take privileged: true out of its securityContext. If it needs one power, give it only that one under capabilities.',
    socket_compose:
      'Take docker.sock out of its volumes. If it only needs to read, put a proxy in between that allows only that.',
    socket_cluster: "Take the hostPath of the container runtime's socket out of its volumes.",
    folders_compose:
      'Mount {folders} read-only (:ro after the path), or mount only the folder it needs.',
    folders_cluster:
      'Set readOnly: true where it mounts {folders}, or mount only the folder it needs.',
    root_compose:
      'Set a user for it in the Compose file, such as user: "1000:1000". Try it first: some images only start as root.',
    root_cluster: 'Try it in a test cluster first: some images only start as root.',
    root_cluster_words:
      'Set runAsNonRoot: true and runAsUser: 1000 in its securityContext. Try it in a test cluster first: some images only start as root.',
    one_at_a_time: 'Do one at a time. The others: {names}.',
    admin_look: 'Look who it is.',
    admin_delete: 'If nobody on your team did this, take it away now.',
    admin_anyone: 'Take it away now: nothing in a cluster needs this.',
    image_look: 'Look what it is and when it started.',
    image_stop: "If it isn't yours, stop it. This keeps its files, so you can look at them later.",
    image_log: "If it isn't yours, save its log first. A container that never started has none.",
    image_scale: 'Then scale it to 0.',
    network_compose:
      'Take network_mode: host out of its Compose file, and publish only the ports it needs.',
    network_cluster:
      "Take hostNetwork: true out of its pod, unless it needs the node's own network.",
    kernel_update: 'The server is offline while it restarts, so pick a quiet hour.',
    kernel_drain: 'First move its pods away.',
    kernel_node:
      "Then update the node and restart it. On a managed cluster, take your provider's new node image instead.",
    update_node: "On a managed cluster, take your provider's new node image instead.",
    uncordon: 'When it is back, let pods run there again.',
    package_update: 'Then restart the programs that use it, or the server.',
    ubuntu_pro: 'This fix comes only with Ubuntu Pro. Turn it on, or move to a newer Ubuntu.',
    other_update: 'Install the updates of your Linux.',
    restart: '{names} is offline while it restarts, so pick a quiet hour.',
    restart_many: 'A {machine} is offline while it restarts: do one at a time.',
    restart_node: 'Then restart it.',
    release_ubuntu: 'Make a backup first. This moves it to the next Ubuntu.',
    release_other:
      'Make a backup first, then move it to a version that still gets updates, or set up a new server.',
    release_node: 'Move to nodes with a newer Linux.',
  },
  // Where we couldn't look: a row for each reason, before the reason itself.
  unseen: {
    machine: "We can't look at {names}",
    all: "We can't look at any {machine}",
    check: "We couldn't check: {names}",
  },
  // Why a check couldn't look, and what helps.
  blind: {
    'old-agent': 'Its agent is older than Security. | Their agents are older than Security.',
    'old-agent_fix': 'Update the agent. | Update the agents.',
    off: 'Security is turned off there.',
    off_fix:
      "Turn it on: take WATCHLOG_SECURITY=false out of the agent's settings, or set security.enabled to true in the chart.",
    'no-agent': 'No agent runs there.',
    'no-agent_fix': "Let the chart's agent run on every node. A virtual node can't run one.",
    silent: 'Its agent stopped sending. | Their agents stopped sending.',
    silent_fix:
      'Look at the agent: it may have stopped, or the {machine} is offline. | Look at the agents: they may have stopped, or the {machine}s are offline.',
    waiting: 'The first look is still running.',
    waiting_fix: 'It takes a few minutes.',
    'no-cluster-agent': 'The cluster agent has not sent its look yet.',
    'no-cluster-agent_fix':
      'Upgrade the chart: Security needs the cluster agent of the same version.',
    denied: "The agent isn't allowed to read it.",
    denied_fix: "The agent runs with as few rights as it can. We don't ask for more here.",
    'denied-admins': "The agent isn't allowed to read who is admin.",
    'denied-admins_fix':
      'Upgrade the chart: it brings a right to read role bindings, and nothing else.',
    'no-systemd': "An agent that runs in Docker can't ask systemd on this Linux.",
    'no-systemd_fix': 'Install the agent as a service instead of a container.',
    format: "The agent can't read this Linux's package database.",
    format_fix: 'We read the databases of Debian, Ubuntu and the Red Hat family.',
    'no-list': 'We have no list of fixes for this Linux.',
    'no-list_fix': 'We know Ubuntu, Debian, Red Hat, Rocky and AlmaLinux.',
    'list-missing': 'The agent has not fetched the list of fixes yet.',
    'list-missing_fix': 'It asks again by itself within a few minutes.',
    'live-patch': "It patches its kernel while it runs, so the version doesn't tell.",
    'live-patch_fix': 'Ask the tool that patches it.',
    foreign: 'The kernel belongs to the machine underneath, not to this one.',
    foreign_fix: 'Only the machine underneath can tell.',
    'no-collector': 'We ask Redis through Applications in a cluster.',
    'no-collector_fix': 'Add Redis under Applications.',
    'no-dates': "We don't know when this Linux stops getting updates.",
    'no-dates_fix': 'We know the dates of the common ones.',
  },
  state: {
    fine: 'None found',
    none: 'Nothing here to check',
    learning: 'Learning what is normal until {date}',
    blind: "Couldn't look",
  },
};
