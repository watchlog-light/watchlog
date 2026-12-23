# An application's page, as one definition

Since 1.7 every application page on one scroll (ADR-252, ADR-254) is the same shell fed by one
definition per application. Nginx was the first; its definition is the example below. Adding an
application, or moving one to this style, means adding files under its own name. It never means
editing the shell.

This guide covers what the files are, each block and how to define it, the rules a page keeps,
how a page is accepted, and the shared files that only the release's lead changes.

## The files of one application

| Where                                                                                  | What                                                                                                                                                                                                                                                                                                                                                                                   |
| -------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `backend/src/modules/integrations/pages/<type>*.ts`                                    | The page's data. The `IntegrationPage` sets `onePage: true` and has a hidden tab `page` that returns the sections' panels. Its other tabs open in drawers, and its item tabs (a site, a queue, a group) are the item drawers.                                                                                                                                                          |
| `backend/src/modules/integrations/pages/index.ts`                                      | **One line**: the type → its `IntegrationPage`.                                                                                                                                                                                                                                                                                                                                        |
| `web/src/apps/<type>/page.ts`                                                          | The definition: sections, jump bar, item drawers, the drawer's subtitle. The default export of `definePage({...})`. It is found by its file, with no registry line.                                                                                                                                                                                                                    |
| `web/src/apps/<type>/en.json`                                                          | Every word of the application: `integrations.<type>.…` (its tabs, panels and page) and `appPage.<type>.…` (the definition's words), plus any reason, metric name or default alert it adds (`integrations.reasons.<code>`, `metricNames.…`, `applications.monitor.alert.…`). It is merged into the shared words. If two files define the same word, `web/test/i18n-keys.test.ts` fails. |
| `web/src/apps/<type>/*.vue`                                                            | The application's own components, when a block of the shell can't say it: a custom section, or a drawer body.                                                                                                                                                                                                                                                                          |
| `backend/test/<type>-*.test.ts`, `web/test/<type>-*.test.ts`, `web/e2e/<type>.spec.ts` | Its tests.                                                                                                                                                                                                                                                                                                                                                                             |
| `docs/site/integrations/<type>.md`                                                     | Its user docs.                                                                                                                                                                                                                                                                                                                                                                         |
| `deploy/test/demo/…`                                                                   | Its demo scenario files, under its own name.                                                                                                                                                                                                                                                                                                                                           |

The definition for Nginx (`web/src/apps/nginx/page.ts`), shortened:

```ts
export default definePage({
  type: 'nginx',
  sections: [
    {
      kind: 'flow',
      id: 'flow',
      titleKey: 'appPage.nginx.flow',
      subKey: 'appPage.nginx.flowSub',
      hintKey: 'appPage.nginx.flowHint',
      columns: { left: 'appPage.nginx.flowLeft', right: 'appPage.nginx.flowRight' },
      open: { left: 'site', right: 'upstream' },
      ribbonKey: 'appPage.nginx.flowRibbon',
      failedKey: 'appPage.nginx.flowFailed',
    },
    {
      pair: [
        {
          kind: 'rows',
          id: 'urls',
          titleKey: 'appPage.nginx.urls',
          subKey: 'appPage.nginx.urlsSub',
          item: 'pattern',
          all: 'urls',
          noneKey: 'appPage.nginx.urlsNone',
        },
        {
          kind: 'causes',
          id: 'causes',
          titleKey: 'appPage.nginx.causes',
          subKey: 'appPage.nginx.causesSub',
        },
      ],
    },
    { kind: 'cards', id: 'cards', titleKey: 'appPage.nginx.else' },
  ],
  jump: [
    { id: 'sec-flow', labelKey: 'appPage.nginx.flow' },
    { id: 'sec-urls', labelKey: 'appPage.nginx.urls' },
    { id: 'sec-causes', labelKey: 'appPage.nginx.causes' },
    { id: 'card-clients', labelKey: 'appPage.nginx.clients' },
    { id: 'card-nginx', labelKey: 'appPage.nginx.itself' },
  ],
  items: {
    site: { eyebrowKey: 'integrations.nginx.item.site', alertKey: 'appPage.nginx.alertOn.site' },
    pattern: {
      eyebrowKey: 'integrations.nginx.item.pattern',
      title: (id) => id.slice(id.indexOf(' ') + 1),
    },
    upstream: {
      eyebrowKey: 'integrations.nginx.item.upstream',
      title: (id, page) => page.panel('sankey')?.right.find((n) => n.id === id)?.name ?? id,
    },
    client: { eyebrowKey: 'integrations.nginx.item.client' },
  },
  drawerSub, // "610 requests a second · 11% 5xx · p95 840 ms · 3 servers"
});
```

## The blocks

The shell draws these blocks in this order. Each block reads the panel of its kind from the tab
`page`. When a page has more than one panel of a kind, the section's `panel` gives the id. The
panel shapes are in `backend/src/modules/integrations/pages/types.ts`.

1. **Header.** This comes from the application row: the logo, the name, the product and where it
   runs. Then the filter (the tab's `filter`, such as Nginx's sites), the range, Alerts (the
   firing count) and Setup (the tab `connection` in a drawer). Nothing to define.
2. **"Right now"** (`hero`). It has a `severity`: ok gives the calm panel, warning or critical the
   tinted one. Then come `sentence` (one sentence in plain words: "Writes are waiting on a
   lock.", or the calm "Everything is answering."), `cause` (lines with the name in bold as the
   value `name`, the time as `at`: since when and why), `target` (the section that "See what
   broke" scrolls to, by its id), `open` (the workload behind it: "Open checkout-api") and four
   `numbers` (each with its unit, an optional "of" and "usually …"). A healthy page has the same
   four numbers and no red. A number's `severity` follows its own value only, so a number that
   looks fine is never coloured and one that doesn't is never white (ADR-325). On a healthy page
   the route adds `last`, the newest resolved alert of the Application (its stored headline, when
   it ended, how long it fired), which the box shows as "Last problem: …" with a link to the
   alert; a page defines nothing for it. "Right now" is always now: read it with `rightNow(ctx)`
   (the last hour by the minute), never with the chosen range, and look up when a problem began in
   `history(ctx)` with `goingSince`. The change it names comes from `lastBefore` in `changes.ts`:
   the last one at or before the beginning, none when the beginning isn't known (ADR-331).
3. **The chart** (`chart`). It has `views`, each with its unit, series (`stacked`, `gradient`,
   `right` for a line on its own scale; units as in `Unit`, `bytes` in B to TB; named by `nameKey`, or by `name` when the data names it: a
   queue, a consumer group), `totalKey` for the tooltip's total and `emptyKey` for
   what to set up, said when nothing was read (send it always; zeros are readings and draw a line at zero). `markers` are drawn as pills: `rollout`, `reload` or `event` (red when warning
   or critical, except a reload). Every view has a value axis. A drag chooses the period that
   every section and drawer follows (`?from=&to=`; in the backend, wrap a tab in `zoom()` from
   `one-page.ts`). Where a short peak is the problem, read a line with `peaks()` and a stack with
   `peakStack()` from `query.ts`: at 6 hours a step is 10 minutes, and one instant per step misses
   what happened between two of them. Only the change "Right now" names is a red pill
   (`chartMarkers`).
4. **The jump bar.** The definition's `jump`: `sec-<section id>` or `card-<card id>`.
5. **Numbered sections**, in the definition's order, numbered 01, 02, …. A `pair` sits side by
   side on wide screens.
   - `flow` (`sankey`): who uses what, with ribbons as wide as their value. There are two
     columns (`left`, `right`) or three (with `middle`: publishers → queues → consumers). Node ids
     are unique across the columns; a link goes from one column to the next. `open` maps each
     column to the item tab its nodes open. When there is no honest "who goes where" data,
     `pairs: false` draws the columns as ranked lists, without ribbons.
   - `rows` (`rows`): worst first, with a pill each. A row has a name (and an optional short word
     before it, like a method) and either `rate` and `p95` (Nginx) or up to three `values` in
     their units. Each row opens `item`; "All N …" opens the view `all`.
   - `causes` (`causes`): why it is slow or failing. There is one bar, then each cause with its
     share, a title in plain words, one sentence (the value `name` or `upstream` in bold), and the
     raw evidence in faint mono (`phrase`, `|`-separated keys). When nothing is wrong, there is
     one calm line (`quiet`). A card with a critical finding moves up under the causes.
   - `cards` (`summaries`): what is healthy stays small. Each card has one number with its words
     (on one line: the words are cut, never the number), one sentence and one bar with its
     legend. A card opens its view. Words that count something
     are written with the number, `{value} [[pool/pools]]`, so the noun follows it (the card draws
     the number large and the rest beside it). A card whose value is `null` has words of its own
     that say why ("no replicas", "not known"), never a 0 before "no ..." and never a unit alone;
     `backend/test/page-cards.test.ts` reads every card with nothing read, 0, 1 and 2.
   - `custom`: an application's own component (`web/src/apps/<type>/…vue`) under the same
     header. It gets `page` (the panels) and `window`, and emits `open` with a drawer.
6. **Drawers.** `?open=<item tab>:<id>` opens an item, and `?open=<view>` opens a view (an old
   `?tab=` link opens the same view). An item drawer loads the backend's hidden tab with
   `?<tab>=<id>`, which reaches the page as `ctx.params[<tab>]`. Name the item tab after one of
   the parameters `backend/src/modules/integrations/routes.ts` accepts (`site`, `upstream`,
   `pattern`, `client`, `statement`, `table`, `prefix`, `command`, `group`, `queue`, and since 1.7
   `router`, `service`, `host`, `pool`, `worker`, `script`, `topic`, `broker`, `node`); ask the
   lead for another. The shared body (`ItemDrawerBody`) puts the cause first (a `causes` panel with
   the page's shares, else the `cause` panel), then cards side by side (each card shows its first three rows, in their units: put the ones that
   matter first), charts with hover and
   axes, bars and rows. A definition can give an item its own `body`. The footer has the
   workload's green button and "Alert on this …" (`alertKey`), when the item's panels have
   scoped alerts.
7. **"All …" lists**: a view (a tab) whose `table` panels are drawn sortable and searchable.
8. **Setup**: the tab `connection`. It says what WatchLog reads, what is missing and what that
   hides, and the one step that adds it (a `code` panel: its lines scroll sideways, never wrap).
9. **"Every view"**: every tab of the page in one muted line at the foot, each opening in its
   drawer. Nothing the earlier tabs showed is lost.

When the tab `page` returns no `hero` (Nginx without its logs), the shell draws that tab's
panels in a grid under the same header. Use this for a source that can't fill the blocks, and
say in Setup what would.

## The rules

- **One source per number.** A number shown in two places (the hero and a section, a section and
  a drawer) comes from one query. A backend test asserts that the two are equal.
- **Cause first.** The hero, the causes section and the drawers state the same cause with the
  same shares. The hero names since when and why when the data knows it (a change event that
  names the failing thing).
- **Healthy things stay small.** A card turns amber or red only with a finding. A healthy page
  has no red.
- **A drawer never shows a failing thing without its reason.** A red row's drawer starts with
  why.
- **Nothing shown that the data can't support.** Where a version or a setting can't fill a block,
  say exactly that and the one step that fills it, instead of "No data yet". Never invent a
  number or a pair.
- **Collection** is read-only and never reads data (rows, documents, values, message or request
  bodies). It stores shapes and patterns, not literals. It has a 2 s timeout, samples at most
  every 10 s, keeps the top 50 at most, documents least-privilege access, and prints its
  measured cost.
- **Kubernetes and servers** both, with tests for each (ADR-124, ADR-207).
- **Old links keep working.** Every earlier tab is a view, and its `?tab=` link opens its drawer.
  Write down where each earlier tab went.
- **Words** live in the application's `en.json`. Colours come from the `--page-*` tokens. There
  are no literals in components.

## Acceptance

For each application, before it is called done:

- Take screenshots at 1440 px in dark, in the broken and the healthy state, plus the light theme,
  390 px, two drawers and each chart view. **Open every image and look at it before writing
  about it.** A run fails on a sign-in page or an empty state (`web/e2e/shots.ts`:
  `assertSignedIn`).
- Compare block by block against the Nginx page: the same spacing, radius, colours, type and
  white button. For each block, write "matches" or what differs.
- Show that every number appearing in two places comes from one query, and that the hero, the
  causes and the drawers state the same cause.
- Data for the pictures comes from real versions, replayed: export a running instance's
  VictoriaMetrics and import it time-shifted, so no run waits on the clock.
- Write a count with both forms of its noun, `{n} [[session waits/sessions wait]]`: the number before
  the pair picks one (`counts()` in `@watchlog/cause-words`, `counted()` in code). `<i18n-t>`
  doesn't pass through it: use `|` and `:plural` there.
- Tests: unit tests for the definition, the queries and the findings; one Playwright spec
  (`web/e2e/<type>.spec.ts`) for the hero, the chart views, the jump bar, a drawer with a chart
  hover, and the healthy and broken states; end-to-end on Kubernetes and on a server when
  collection changes.

## Shared files: only the release's lead changes these

When something is needed from them, ask for it and work around it in your own files until it
lands. A registry line in `backend/src/modules/integrations/pages/index.ts` is the one
exception: add your one line.

- `web/src/components/app-page/*`: the shell and its blocks (`AppPage.vue`, `AppSection.vue`,
  `StatusHero.vue`, `ViewsChart.vue`, `ChartPlot.vue`, `DrawerChart.vue`, `JumpPills.vue`,
  `SectionHeader.vue`, `FlowDiagram.vue`, `StateRows.vue`, `CausesList.vue`, `SummaryCards.vue`,
  `AppDrawer.vue`, `ItemDrawerBody.vue`, `SortableTable.vue`, `SparkLine.vue`, `StatePill.vue`)
- `web/src/apps/types.ts`, `web/src/apps/index.ts`
- `web/src/lib/app-page.ts`, `web/src/lib/plot-scale.ts`, `web/src/lib/panels.ts`
- `web/src/views/ApplicationPage.vue`, `web/src/i18n/index.ts`, and the shared sections of
  `web/src/i18n/en.json` (`appPage`, `integrations.page`, `integrations.panel`)
- `web/src/components/panels/*` (the panels drawn inside drawers)
- `backend/src/modules/integrations/pages/types.ts`, `schema.ts`, `one-page.ts`, `query.ts`,
  `generic.ts`, `reasons.ts`, and `backend/src/modules/integrations/routes.ts`
- `packages/api-types/*` (generated from the schema)
- `packages/design-tokens/*`

Files shared by line, such as `backend/src/modules/query/catalog.ts`,
`backend/src/modules/integrations/alert-defaults.ts`, `collector-config.ts` and the agent's
integrations collector registry: change only your own application's entries, and don't
reorder them. The lead resolves the merge.
