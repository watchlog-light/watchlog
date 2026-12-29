// SPDX-License-Identifier: AGPL-3.0-only
// The words of the Security page: the dashboard merges them into its messages (`security.*`),
// the backend's messages and MCP render the same templates. Written in the part of vue-i18n's
// format that cause-words' renderTemplate knows: `{name}`, forms split by `|`, no `@`.
// What a template claims is a stored fact; what WatchLog can't know is said so.

export const SECURITY_WORDS = {
  area: {
    ports: 'Open ports',
    logins: 'Logins',
    programs: 'Programs',
    changes: 'System changes',
    network: 'Network',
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
    login_guessing: 'Password guessing',
    login_after_guessing: 'Logins after many wrong passwords',
    login_new_network: 'Logins from new networks',
    login_root: 'Logins as root',
    login_password_unusual: 'Passwords where a key is usual',
    ssh_key_new: 'New SSH keys',
    user_new: 'New users',
    user_admin: 'New admin rights',
    run_from_tmp: 'Programs in temporary folders',
    run_deleted: 'Programs whose file is gone',
    run_memory_only: 'Programs that exist only in memory',
    mining: 'Mining programs',
    server_shell: 'Shells started by web servers, databases and apps',
    fake_kernel_name: 'Programs that pretend to be part of Linux',
    reverse_shell: 'Shells tied to another machine',
    exec_not_in_image: "Programs their container's image never had",
    container_shell: 'Shells opened in containers',
    scan_tool: 'Scanning tools',
    process_hidden: 'Programs hidden from the process list',
    secrets_read: 'Programs that read passwords or private keys',
    logs_wiped: 'Programs that empty logs',
    cron_downloads: 'New jobs that download something',
    service_new: 'New services that start with the {machine}',
    ld_preload: 'Files that load themselves into every program',
    kernel_module_new: 'New kernel modules',
    system_file_replaced: 'Replaced system programs',
    sshd_config_changed: "Changes of SSH's settings",
    sudoers_changed: 'Changes of the admin rules',
    login_log_emptied: 'Lines gone from the login log',
    security_service_stopped: 'Stopped security services',
    dns_changed: 'Changes of the DNS servers',
    mining_pool: 'Connections to mining pools',
    tor: 'Connections to the Tor network',
    raw_ip: 'Connections to addresses without a name',
    large_upload: 'A lot of data to somewhere new',
    attacking_others: 'Attacks on others from here',
    database_calls_out: 'Databases that call the internet',
    cloud_keys: 'Containers that ask the cloud for keys',
    container_privileged: 'Containers with full power',
    container_docker_socket: 'Containers that control Docker',
    container_host_disk: "Containers that can change their {machine}'s disk",
    container_root: 'Containers that run as root',
    cluster_admin_new: 'New cluster admins',
    image_unknown_source: 'Images from new places',
    pod_host_network: "Containers on their {machine}'s own network",
    container_escape: 'Programs that step out of their container',
    kernel_exploited: 'Kernel holes attackers use',
    package_exploited: 'Package holes attackers use',
    reboot_pending: 'Fixes waiting for a restart',
    os_end_of_life: 'Linux versions without updates',
  },
  // A finding's title, by row (rowsOf's `id`, with `_` for its `:`).
  title: {
    docker_api_open: 'Docker takes orders from anyone',
    docker_api_open_used:
      'Someone started a container from outside | Someone started containers from outside',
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
    login_guessing: 'Someone is guessing passwords',
    login_after_guessing:
      'A login worked after many wrong ones | Logins worked after many wrong ones',
    login_new_network: 'A login came from a new network | Logins came from new networks',
    login_root: 'root logged in',
    login_password_unusual:
      'A password was used where a key is usual | Passwords were used where keys are usual',
    ssh_key_new: 'A new SSH key was added | New SSH keys were added',
    user_new: 'A new user was made | New users were made',
    user_admin_group: 'A user got admin rights | Users got admin rights',
    user_admin_root: 'A second account is root | Other accounts are root',
    run_from_tmp: 'A program runs from a temporary folder | Programs run from temporary folders',
    run_deleted: 'A program runs, but its file is gone | Programs run, but their files are gone',
    run_memory_only: 'A program exists only in memory | Programs exist only in memory',
    mining: 'A mining program is running | Mining programs are running',
    server_shell:
      'A web server, a database or an app started a shell | Web servers, databases or apps started shells',
    fake_kernel_name:
      'A program pretends to be part of Linux | Programs pretend to be part of Linux',
    reverse_shell: 'A shell is tied to an outside address | Shells are tied to outside addresses',
    reverse_shell_inside: 'A shell is tied to another machine | Shells are tied to other machines',
    exec_not_in_image:
      'A container runs a program its image never had | Containers run programs their images never had',
    container_shell: 'Someone opened a shell in a container | Someone opened shells in containers',
    container_shell_used:
      'Someone opened a shell in a container from outside | Someone opened shells in containers from outside',
    scan_tool: 'A scanning tool was started | Scanning tools were started',
    process_hidden:
      'A program is hidden from the process list | Programs are hidden from the process list',
    secrets_read:
      'A program read passwords or private keys | Programs read passwords or private keys',
    logs_wiped: 'A program emptied a log | Programs emptied logs',
    mining_pool: 'A program talks to a mining pool | Programs talk to mining pools',
    tor: 'A program talks to the Tor network | Programs talk to the Tor network',
    raw_ip: 'An app talks to an address without a name | Apps talk to addresses without a name',
    large_upload: 'A lot of data went somewhere new',
    attacking_others: 'Your {machine} is attacking others | Your {machine}s are attacking others',
    database_calls_out: 'A database calls the internet | Databases call the internet',
    cloud_keys:
      'A container asked the cloud for its keys | Containers asked the cloud for their keys',
    container_escape:
      'A program stepped out of its container | Programs stepped out of their containers',
    cron_downloads_runs: 'A new job runs what it downloads | New jobs run what they download',
    cron_downloads_temp:
      'A new job runs a program from a temporary folder | New jobs run programs from temporary folders',
    cron_downloads_saves: 'A new job downloads something | New jobs download something',
    service_new:
      'A new service starts with the {machine} | New services start with their {machine}',
    ld_preload: 'A file loads itself into every program | Files load themselves into every program',
    kernel_module_new: 'A new kernel module was loaded | New kernel modules were loaded',
    system_file_replaced_now: 'A system program was replaced | System programs were replaced',
    system_file_replaced_before:
      "A system program isn't its package's | System programs aren't their packages'",
    sshd_config_changed: "SSH's settings changed",
    sudoers_changed: 'The admin rules changed',
    login_log_emptied: 'Lines are gone from the login log',
    security_service_stopped: 'A security service stopped | Security services stopped',
    dns_changed: 'The DNS servers changed',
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
    program: '{path} in {name}',
    shell: '{by} in {name}',
    on_all: '{names} on all {n} {machine}s',
    on_both: '{names} on both {machine}s',
    containers: '{n} containers on {m} [[server/servers]]',
    workloads: '{n} workloads in {m} [[namespace/namespaces]]',
    users: '{n} users on {m} {machine}s',
    files: '{n} files on {m} {machine}s',
    services: '{n} services on {m} {machine}s',
    modules: '{n} modules on {m} {machine}s',
    programs: '{n} programs on {m} {machine}s',
    jobs: '{n} jobs',
    namespaces: 'In the namespace {names} | In the namespaces {names}',
    projects: 'In the project {names} | In the projects {names}',
  },
  // How somebody logged in.
  way: {
    key: 'a key',
    password: 'a password',
    certificate: 'a certificate',
    other: 'another way',
  },
  // SSH's settings, as sshd_config writes them.
  setting: {
    port: 'Port',
    listenaddress: 'ListenAddress',
    passwordauthentication: 'PasswordAuthentication',
    kbdinteractiveauthentication: 'KbdInteractiveAuthentication',
    pubkeyauthentication: 'PubkeyAuthentication',
    authenticationmethods: 'AuthenticationMethods',
    permitrootlogin: 'PermitRootLogin',
    permitemptypasswords: 'PermitEmptyPasswords',
    usepam: 'UsePAM',
    allowusers: 'AllowUsers',
    denyusers: 'DenyUsers',
    allowgroups: 'AllowGroups',
    denygroups: 'DenyGroups',
    authorizedkeysfile: 'AuthorizedKeysFile',
    authorizedkeyscommand: 'AuthorizedKeysCommand',
    trustedusercakeys: 'TrustedUserCAKeys',
    permituserenvironment: 'PermitUserEnvironment',
    allowtcpforwarding: 'AllowTcpForwarding',
    gatewayports: 'GatewayPorts',
    permittunnel: 'PermitTunnel',
    strictmodes: 'StrictModes',
    forcecommand: 'ForceCommand',
  },
  log: {
    journal: 'The journal',
    other: 'a log',
  },
  // A program without a file, and what one read (the agent's fixed list of files).
  program: {
    memory: 'A program without a file',
  },
  secret: {
    shadow: "this {machine}'s passwords",
    'ssh-key': 'a private SSH key',
    cloud: "a cloud account's keys",
    kube: "a cluster's keys",
    token: "its pod's token",
    other: 'secrets',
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
    tries: '{tries} try since yesterday. | {tries} tries since yesterday.',
    tries_none: 'None worked.',
    after_guessing:
      'From {addr}, {since}, after {wrong} wrong password. Is it yours? | From {addr}, {since}, after {wrong} wrong passwords. Is it yours?',
    login: 'From {addr}, {since}, with {way}. Is it yours?',
    password_unusual: 'From {addr}, {since}. This account uses a key otherwise. Is it yours?',
    key_since: 'For the user {user}, {since}. | For the users {user}, {since}.',
    key_users: 'For the user {user}. | For the users {user}.',
    is_yours: 'Is it yours?',
    since: 'Since {since}. Is it yours?',
    since_only: 'Since {since}.',
    are_yours: 'Are they yours?',
    before: 'It was there when we first looked. | They were there when we first looked.',
    admin_group: 'In the group {group}, since {since}. Is it yours?',
    uid0: 'It has the number 0, so it can do everything root can. | They have the number 0, so they can do everything root can.',
    unit_runs: 'It runs what it downloads.',
    unit_temp: 'It runs from a temporary folder.',
    preload_known: 'It belongs to a package. | They belong to packages.',
    file_replaced: 'Since {since}, and no update brought it.',
    files_replaced: 'No update brought them.',
    file_before:
      'It was already another one when we first looked. | They were already other ones when we first looked.',
    settings: '{names}, since {since}. Is it yours?',
    sudo_free: 'Since {since}, one more rule asks for no password. Is it yours?',
    log_gone: "Seen {since}. The daily cleanup of logs doesn't do this.",
    logs_gone: "The daily cleanup of logs doesn't do this.",
    guard: "It hasn't run since {since}.",
    guards: "They don't run any more.",
    dns: 'It asks {servers} since {since}. Is it yours?',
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
    talks: 'It talks to {addr}, since {since}.',
    talks_shell: "A web server's or app's shell started it, and it talks to {addr}.",
    talks_yours: 'It talks to {addr}, port {port}, since {since}. Is it yours?',
    mines_pool_hot: 'It uses a whole core and talks to {pool}.',
    mines_pool_name: "It has a miner's name and talks to {pool}.",
    mines_name_hot: "It has a miner's name and has used a whole core since it began.",
    pool: 'It talks to {pool}, port {port}, since {since}.',
    fake: "It uses a name of the kernel's own threads, but those have no file.",
    tied: 'Someone at {addr} can type commands there, since {since}.',
    tied_over: 'Someone at {addr} could type commands there, {since}.',
    tied_yours: 'It is tied to {addr}, since {since}. Is it yours?',
    through: 'From {addr}, through port {port}, {since}.',
    happened: 'Seen {since}. Is it yours?',
    hidden: "The kernel has it, and the list of processes doesn't show it.",
    read: 'It read {what}, {since}. Is it yours?',
    wiped: 'It emptied {file}, {since}. Is it yours?',
    attacks:
      'It tried {tries} address within a minute, on port {port}. | It tried {tries} addresses within a minute, on port {port}.',
    sent: '{size} went to {addr} within an hour. Is it yours?',
    never_before: 'It never did before. Is it yours?',
    stepped_out: 'It reached the {machine} itself, {since}.',
    stepped_out_yours: 'It has full power over its {machine}, and used it, {since}. Is it yours?',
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
    docker_api_open_used: 'somebody came in here',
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
    guessed: 'being guessed',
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
    turned: 'all turned away',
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
    program_file: 'This shows whose it is and when it was made.',
    program_container: 'This shows what runs in its container.',
    program_pod: 'This shows its pod and when it started.',
    program_stop: "If it isn't yours, stop it. Its file stays, so you can look at it later.",
    program_stop_memory: "If it isn't yours, stop it. It has no file, so nothing of it stays.",
    program_stop_container:
      "If it isn't yours, start its container again: that ends it. Its file stays there until you make the container anew from its image.",
    program_stop_pod:
      "If it isn't yours, save the pod's log and delete the pod. A new one starts from the image.",
    program_stop_words:
      "If it isn't yours, stop it. Other programs may use the same file, so look at each one first: {path}",
    program_image:
      'If it is yours, put it into the image: then every program there is one you chose.',
    fake_look:
      'This shows programs that call themselves a part of the kernel and were not started by it.',
    fake_stop: 'This stops them.',
    hidden_look: 'This shows processes that something was laid over.',
    hidden_trust:
      "Don't trust what this {machine} shows you any more. Save your data and move to a new {machine}.",
    shell_end: "If it isn't yours, end it: this stops what talks to {addr}.",
    shell_docker:
      'A shell like this comes from docker exec. If nobody on your team opened it, look who may use Docker here.',
    shell_kubectl:
      'A shell like this comes from kubectl exec. If nobody on your team opened it, look who may use the cluster.',
    door_now: 'This closes port {port} to strangers at once, until the next restart.',
    app_log: 'This shows what {name} wrote at that time.',
    app_hole:
      'If it never starts a shell by itself, somebody may be using a hole in it. Update it, and keep it offline until then.',
    app_hole_after:
      'They came in somewhere. Look at the program that started this shell: update it, and keep it offline until then.',
    scan_who: 'If nobody on your team started it, somebody looks for more machines from here.',
    read_shadow:
      "If it isn't yours, change every password of this {machine}: somebody can now try to guess them elsewhere.",
    read_ssh_key:
      "If it isn't yours, make new keys for the ones that lie on this {machine}, and take the old ones out wherever they open something.",
    read_cloud: "If it isn't yours, make new keys in your cloud account and turn the old ones off.",
    read_kube:
      "If it isn't yours, take away what this login may do in the cluster, and make a new one.",
    read_token:
      "If it isn't yours, look what the pod's service account may do: somebody else can do the same now.",
    read_other: "If it isn't yours, change what lies there.",
    net_look: 'The Egress page shows where it connects to, since when and how much it sends.',
    net_expected: 'If it is yours, mark the address as expected there too.',
    cloud_off:
      "If this app needs no rights in your cloud, close its way to 169.254.169.254: with a NetworkPolicy, or in your cloud's settings for the machine.",
    freeze: 'This freezes the container. What runs in it stops at once, and the traces stay.',
    freeze_theirs:
      'If nobody on your team made it, freeze it. What runs in it stops at once, and the traces stay.',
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
    guess_ban:
      'Tools like fail2ban also shut out an address after a few wrong passwords. Keys are the better answer.',
    login_look: 'This shows the logins of {user} in the last 2 days.',
    password_new:
      "If it isn't yours, give {user} a new password now: somebody knows the old one. Then look what else is new here: keys, users, jobs, services.",
    key_stolen:
      "If it isn't yours, somebody has a key of {user}. This shows its keys: take the one with {print} out. Then look what else is new here: users, jobs, services.",
    way_stolen:
      "If it isn't yours, take away how {user} logs in. Then look what else is new here: keys, users, jobs, services.",
    root_own:
      'If it is yours, log in as your own user and use sudo next time: then the log says who it was.',
    left_behind:
      "Somebody who was in can leave things we can't see. If you aren't sure, save your data and move to a new {machine}.",
    key_look: 'This shows the keys of {user}. The new one is {print}.',
    key_off: "If it isn't yours, turn it off: this puts a # before line {line}.",
    key_off_words:
      "If it isn't yours, take line {line} out of the file that AuthorizedKeysFile in sshd_config names.",
    user_look: 'This shows its groups.',
    user_lock:
      'If nobody on your team made it, lock it. Its files stay, so you can look at them later.',
    group_out:
      'If nobody on your team did this, take the right away. Whoever is logged in as {user} keeps it until the next login.',
    root_look: 'This shows every account that is root.',
    root_out:
      'If nobody on your team made it, take it out. The warning that it is in use is about root itself.',
    job_look: 'This shows what it does.',
    job_out:
      "If it isn't yours, move it away from cron. It stays in /root, so you can look at it later.",
    job_line: "If it isn't yours, take its line out, with crontab -e as the user it belongs to.",
    job_line_etc: "If it isn't yours, take its line out of /etc/crontab.",
    cronjob_off: "If it isn't yours, switch it off. It stays there, so you can look at it later.",
    unit_look: 'This shows what it starts.',
    unit_off:
      "If it isn't yours, stop it and keep it from starting again. Its file stays, so you can look at it later.",
    preload_look: 'This shows which files are loaded.',
    preload_off:
      "If you didn't set this, move the list away and restart. It stays in /root. Until then, programs here may not show you everything.",
    module_look: 'This shows what it is. Drivers of graphics cards and disks are often like this.',
    module_off: "If you don't know it, unload it.",
    file_look:
      'This compares {package} with what was installed. A line with a 5 is a file that holds something else.',
    file_back: 'Install the package again.',
    ssh_files: "This shows when each file of SSH's settings changed.",
    ssh_back: "If it isn't yours, put the old settings back. This checks and loads them.",
    sudo_look: 'This shows the rules.',
    sudo_back:
      "If one isn't yours, take it out with sudo visudo: it checks the rules before it saves them.",
    log_left: 'This shows the logins that the journal still has.',
    log_who:
      'If nobody on your team did this, somebody may have hidden a login. Look what else is new here: keys, users, jobs, services.',
    guard_look: 'This shows why it stopped.',
    guard_on: 'If nobody on your team stopped it, start it again.',
    guard_ufw: 'If nobody on your team turned it off, look at its rules, then turn it on again.',
    dns_look: 'This shows the DNS servers in use.',
    dns_back:
      "If it isn't yours, set them back where your Linux keeps them: netplan, NetworkManager or /etc/resolv.conf. Then restart systemd-resolved, if it runs: until then it keeps the wrong ones. Whoever answers for names can send this {machine} anywhere.",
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
    'old-agent': 'Its agent is too old for this. | Their agents are too old for this.',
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
    'no-log': 'We found no log of SSH logins there.',
    'no-log_fix': 'We read the journal, /var/log/auth.log and /var/log/secure.',
    partly: "The agent can't read every user's files there.",
    partly_fix:
      "On a node it runs with few rights, and homes on another machine's disk are left out. The rest is looked at.",
    'no-systemd': "An agent that runs in Docker can't ask systemd on this Linux.",
    'no-systemd_fix': 'Install the agent as a service instead of a container.',
    format: "The agent can't read this Linux's package database.",
    format_fix: 'We read the databases of Debian, Ubuntu and the Red Hat family.',
    'no-list': 'We have no list of fixes for this Linux.',
    'no-list_fix': 'We know Ubuntu, Debian, Red Hat, Rocky and AlmaLinux.',
    'list-missing': 'The agent has not fetched the list of fixes yet.',
    'list-missing_fix': 'It asks again by itself within a few minutes.',
    'no-network-list': 'The agent has no list to compare with that is new enough.',
    'no-network-list_fix':
      'It asks again by itself within a few minutes. If this stays, update WatchLog: its list of the Tor network is good for 30 days.',
    'no-ebpf': "The agent can't watch what runs there as it starts.",
    'no-ebpf_fix':
      "It needs Linux 5.8 or newer with BTF, and it must be allowed to use eBPF. The agent's log says which one is missing.",
    kernel: "This Linux can't tell the agent that.",
    kernel_fix: 'On ARM it needs Linux 6.4 or newer.',
    started: 'It sees programs only from their start on.',
    started_fix: 'On ARM nodes, Linux 6.4 or newer shows those that ran before too.',
    'no-names': "The agent can't read the answers of the name server there.",
    'no-names_fix': "On ARM it needs Linux 6.4 or newer. The pool's address alone doesn't tell.",
    'rule-off': 'The alert rule for this is turned off.',
    'rule-off_fix': 'Turn it on under Alerts, Rules: Egress and Security use the same one.',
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
