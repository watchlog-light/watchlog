# Trademarks

The WatchLog name and the WatchLog logo are trademarks of the WatchLog maintainer. They are
not covered by the code's licences.

The [AGPL-3.0](LICENSE) lets you use, change and share the code. It doesn't give you
the right to use the name or the logo (AGPL-3.0 section 7(e)). This policy says what you can
do with them.

## Fine without asking

- **Saying what your work is built on or works with**, accurately: "works with WatchLog",
  "a Helm chart for WatchLog", "based on WatchLog", "a fork of WatchLog".
- **Talking about WatchLog:** articles, talks, tutorials, reviews and comparisons.
- **Running WatchLog unchanged**, for yourself or your organisation, under its own name.
- **Sharing unchanged releases** with the name and logo as they are.

When you use the name like this, don't make it look like the maintainer made, endorses or
supports your product or service.

## Needs a different name and logo

- **Forks and changed versions you distribute.** If you share a changed build, publish an
  image or run a public service from changed code, give it your own name and logo. The
  name must not be WatchLog or easily mistaken for it (for example "WatchLog Pro" or
  "WatchLogs"). Keep the licence and copyright notices, and you may say it is based on
  WatchLog.
- **Products and services that aren't WatchLog**, such as a hosted offering, a plugin or
  a company name. These can't use the name or the logo as their own.
- **Domain names, package names and social accounts** that use the name in a way that
  could be mistaken for the project's own.

To do this with a fork, change the name in the UI, the image and chart names, and the
logo. The logo is in `packages/design-tokens/assets/` and the name in
`web/src/i18n/en.json`.

## Other marks

Kubernetes, Docker, Linux, Redis, PostgreSQL, MySQL, NGINX, RabbitMQ, MongoDB, Traefik, Apache Kafka, Elasticsearch and PHP are
trademarks of their respective owners (Linux is the registered trademark of Linus Torvalds). WatchLog is not affiliated with them, and they don't
sponsor or endorse it. The dashboard shows their logos only to name what it monitors: the
kind of cluster, and the services on the Applications page.

- **Kubernetes logo** (`web/src/assets/brands/kubernetes.svg`): © The Linux Foundation, from
  [cncf/artwork](https://github.com/cncf/artwork/tree/main/projects/kubernetes), licensed
  under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) and used under the
  [Linux Foundation trademark usage guidelines](https://www.linuxfoundation.org/legal/trademark-usage).
- **Docker logo** (`web/src/assets/brands/docker.svg`): the Docker mark from Docker's
  [brand resources](https://www.docker.com/company/newsroom/media-resources/), unchanged, used
  under Docker's [trademark guidelines](https://www.docker.com/legal/trademark-guidelines/).

- **Service logos** (`web/src/assets/brands/redis.svg`, `postgres.svg`, `nginx.svg`,
  `rabbitmq.svg`, `mysql.svg`, `mongodb.svg`, `traefik.svg`, `kafka.svg`, `elasticsearch.svg`, `php.svg`): the icons from
  [Simple Icons](https://simpleicons.org) 16.36.0 (CC0 1.0), filled with each brand's colour,
  used under each owner's guidelines ([PostgreSQL](https://www.postgresql.org/about/policies/trademarks/),
  [Redis](https://redis.io/legal/trademark-policy/), [RabbitMQ](https://www.rabbitmq.com/trademark-guidelines),
  [NGINX](https://www.f5.com/company/policies/trademarks),
  [MySQL](https://www.oracle.com/legal/trademarks.html),
  [Traefik](https://traefik.io/legal/), [PHP](https://www.php.net/license/),
  [Apache Kafka](https://www.apache.org/foundation/marks/); Kafka's black mark is shown in white,
  its one-colour reversed form, so it reads on the dark dashboard).

- **Linux mark** (Tux, on the website's platform icons next to Kubernetes and Docker; the
  dashboard shows a plain server icon): the "Linux" icon from
  [Simple Icons](https://simpleicons.org) 16.36.0 (CC0 1.0), in its colour there (`#FCC624`).
  Tux was drawn by Larry Ewing with The GIMP, who allows its use and change with that credit.
  The name is used under the Linux Foundation's
  [rules for the Linux mark](https://www.linuxfoundation.org/legal/the-linux-mark), to say
  what WatchLog runs on.

- **OpenAI's Blossom** (`web/src/assets/brands/openai-blossom-black.svg` and
  `openai-blossom-white.svg`): OpenAI's files `OAI_OpenAI-Blossom_Black.svg` and
  `OAI_OpenAI-Blossom_White.svg` from the logo download on [OpenAI's brand
  page](https://openai.com/brand/), byte for byte as provided: not recoloured, cropped or
  changed. The Blossom and the names OpenAI, ChatGPT and Codex are trademarks of OpenAI. WatchLog
  shows the Blossom only on controls that connect to ChatGPT: the dashboard's **Connect to
  ChatGPT** button (black on the light theme, white on the dark one, smaller than WatchLog's
  logo), and the website's ChatGPT button and tab on the MCP page. OpenAI doesn't sponsor or
  endorse WatchLog, and isn't a partner of it.
- **Claude** and **Anthropic** are trademarks of Anthropic. WatchLog uses the name Claude only
  to name the app it connects to, as in **Add to Claude**. It doesn't show the Claude logo:
  Anthropic provides that logo only for its Linked Billing button, and its trademark guidelines
  allow other uses only with its permission. The button has a neutral chat icon instead.
  Anthropic doesn't sponsor or endorse WatchLog.

The Kubernetes, Docker and OpenAI files are the owners' artwork as published, not changed or
recoloured. Forks keep these notices with the files.

## Questions

If you're unsure whether a use is fine, or want permission for one not listed here, ask
at hello@watchlog.io.
