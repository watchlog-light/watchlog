// SPDX-License-Identifier: AGPL-3.0-only
// The alert-worker process (SPEC §5.1, ADR-073): `node dist/alert-worker.js`.
import { pino } from 'pino';
import { buildApp } from './app.js';
import { eeHost, loadEeModules } from './ee.js';
import { useNetworkEvidence } from './modules/causes/gather.js';
import { loadConfig, uptimeOn, type Config } from './config.js';
import { setEgressLearningDays } from './modules/egress/learning.js';
import { createDb, describeDbError, waitForDatabase } from './db/index.js';
import { checkSecretKey, usePreviousSecretKey } from './lib/secrets.js';
import { HttpClient } from './modules/alerts/channels.js';
import { EgressPolicy } from './lib/egress.js';
import {
  KEEP_BUDGET_MS,
  KEEP_EVERY_MS,
  keepCauses,
  RECORD_EVERY_MS,
  recordCauses,
  workerCauses,
  workerChanges,
} from './modules/alerts/likely-cause.js';
import { CausesService } from './modules/causes/likely.js';
import { SetupState } from './modules/setup/service.js';
import { deliverDue } from './modules/alerts/delivery.js';
import { queueWeeklySummaries, SUMMARY_EVERY_MS } from './modules/alerts/summary.js';
import { pollTelegramVerifications } from './modules/alerts/telegram.js';
import { SettingsService } from './modules/settings/service.js';
import { ensureDefaultRules, lookupEvaluator } from './modules/alerts/rules.js';
import {
  ensureAnomalyRule,
  parseAlertKeys,
  setAnomalyAlertKeys,
  setAnomalyGate,
} from './modules/anomaly/alerts.js';
import { hasWhatChanged } from './modules/anomaly/gate.js';
import { LICENSE_JOBS_EVERY_MS, runLicenseJobs } from './modules/license/jobs.js';
import { LicenseService } from './modules/license/service.js';
import { configureOwnAlerts } from './modules/own-metrics/alerts.js';
import { ownLimitsProvider } from './modules/own-metrics/limits.js';
import { OwnUsual } from './modules/own-metrics/usual.js';
import { watchedQueries } from './modules/own-metrics/watched.js';
import { setExtraQueries } from './modules/anomaly/keys.js';
import { AlertWorker } from './modules/alerts/worker.js';
import { runUptimeJobs, UPTIME_JOBS_EVERY_MS } from './modules/uptime/jobs.js';
import { MeasurementsService } from './modules/measurements/service.js';
import { UPTIME_RULES, useUptimeWhy } from './modules/uptime/alerts.js';
import { runApiTokenJobs, TOKEN_JOBS_EVERY_MS } from './modules/api-tokens/jobs.js';
import { EntitlementsService } from './modules/entitlements/service.js';
import { metricsClient } from './modules/entitlements/metrics.js';
import { recordUsage, USAGE_EVERY_MS } from './modules/entitlements/usage.js';
import { LIMIT_MAIL_EVERY_MS, sendLimitEmails } from './modules/entitlements/limit-mail.js';
import type { WorkerTask } from './modules/alerts/worker.js';
import { FunnelRecorder } from './modules/funnel/recorder.js';
import { DAY7_EVERY_MS, recordDay7Active } from './modules/funnel/day7.js';
import { LIFECYCLE_EVERY_MS, sendLifecycleEmails } from './modules/lifecycle/job.js';
import { AGENT_FACTS_EVERY_MS, agentFactsTask } from './modules/internal/agent-facts.js';
import { deleteOldFunnelRows, FUNNEL_RETENTION_EVERY_MS } from './modules/funnel/retention.js';
import {
  EGRESS_BACKFILL_EVERY_MS,
  EGRESS_FORGET_EVERY_MS,
  EGRESS_MINUTE_EVERY_MS,
  runEgressBackfill,
  runEgressForget,
  runEgressMinute,
  type EgressDeps,
} from './modules/egress/inventory.js';
import { EGRESS_ONE_OFFS_ALL_EVERY_MS, runEgressOneOffs } from './modules/egress/one-offs.js';
import { listsSource } from './modules/security/lists/current.js';
import { LISTS_EVERY_MS, refreshLists } from './modules/security/lists/daily.js';
import { runSecurity, SECURITY_EVERY_MS, type SecurityDeps } from './modules/security/task.js';
import {
  DATA_RIGHTS_EVERY_MS,
  runDeletions,
  runInactivity,
} from './modules/data-rights/service.js';
import { pruneHistory, RETENTION_EVERY_MS } from './modules/data-rights/retention.js';
import {
  NGINX_CLIENTS_PURGE_EVERY_MS,
  purgeNginxClients,
} from './modules/settings/nginx-clients-purge.js';

let config: Config;
try {
  config = loadConfig();
} catch (err) {
  console.error(`watchlog alert-worker cannot start: ${(err as Error).message}`);
  process.exit(1);
}
const log = pino({
  name: 'alert-worker',
  level: config.logLevel,
  ...(config.isDevelopment ? { transport: { target: 'pino-pretty' } } : {}),
});
// Cloud (ADR-174): each org's evaluation as watchlog_app under RLS, inside withOrg; the work
// across orgs (listing orgs, the outbox, Telegram polling, token jobs, pruning) as the owner.
// Community: one connection, as in 0.5.0.
const cloud = config.edition === 'cloud';
const db = createDb(config.database, { orgScoped: cloud });
const systemDb = cloud ? createDb(config.databaseSystem) : db;

try {
  // The backend applies the migrations; on a fresh install this may start first.
  await waitForDatabase(
    () => db.selectFrom('alert_worker_heartbeats').select('worker_id').limit(1).execute(),
    { log: (msg) => log.info(msg) },
  );
} catch (err) {
  log.error(describeDbError(err, config.database));
  process.exit(1);
}
usePreviousSecretKey(config.previousSecretKey);
setEgressLearningDays(config.egressLearningDays);
try {
  await checkSecretKey(systemDb, config.secretKey);
} catch (err) {
  log.error(`watchlog alert-worker cannot start: ${(err as Error).message}`);
  process.exit(1);
}
// Cloud: users' Slack and webhook URLs go through the egress policy again at send time,
// connecting only to an address that passed (ADR-181).
const http = new HttpClient(config.proxy, cloud ? new EgressPolicy() : null);
const settings = new SettingsService(systemDb, config);
// The likely cause in the messages (ADR-148, ADR-157): probable cause reads the public API,
// so the worker builds the app in-process and reads it as a viewer of each alert's org.
const reads = await buildApp(config, {
  db,
  systemDb,
  setup: new SetupState(),
  serviceReads: true,
});
// Cloud's plans (ADR-177): the metrics tiers, the hourly usage and the limit emails.
const entitlements = cloud ? new EntitlementsService(systemDb) : null;
// Cloud's funnel (ADR-179): the first notification, a Telegram chat connected, day7_active.
const funnel = cloud ? new FunnelRecorder(db, log) : null;
const victoria = metricsClient(config, entitlements, log);
// Anomaly alerts (ADR-200): only orgs with What changed (Pro in Cloud, the demo's org) get the
// rule and its alerts; Community never. The keys that may alert come from the setting.
// Self-hosted Enterprise (ADR-232): a licence with `pro` turns What changed on for every org.
const license = new LicenseService({ config, db });
const whatChanged = (orgId: string) => hasWhatChanged(config, entitlements, orgId, license);
// Alerts on a user's own metrics (1.0.0, ADR-236): the org's limits (Free has none, the usual
// range is Pro's) and a watched metric's usual range, read here as the server reads them.
configureOwnAlerts({
  limits: ownLimitsProvider({ config, db, entitlements, license }),
  usual: new OwnUsual(victoria),
});
// What changed scores the watched own metrics with its own keys (ADR-238).
setExtraQueries(watchedQueries);
setAnomalyGate(whatChanged);
try {
  setAnomalyAlertKeys(parseAlertKeys(process.env.WATCHLOG_ANOMALY_ALERT_KEYS));
} catch (err) {
  log.error(`watchlog alert-worker cannot start: ${(err as Error).message}`);
  process.exit(1);
}
const cloudTasks: WorkerTask[] = funnel
  ? [
      {
        name: 'usage',
        everyMs: USAGE_EVERY_MS,
        run: async (now) => {
          await recordUsage({ systemDb, db }, now);
        },
      },
      {
        name: 'plan-limit-emails',
        everyMs: LIMIT_MAIL_EVERY_MS,
        run: async (now) => {
          await sendLimitEmails({ systemDb, settings: () => settings.alerting(), log }, now);
        },
      },
      // The lifecycle emails (ADR-179): across orgs, each record written inside its org.
      {
        name: 'lifecycle-emails',
        everyMs: LIFECYCLE_EVERY_MS,
        run: async (now) => {
          await sendLifecycleEmails(
            {
              systemDb,
              db,
              secretKey: config.secretKey,
              from: config.lifecycleFrom,
              replyTo: config.lifecycleReplyTo,
              settings: () => settings.alerting(),
              log,
              uptime: uptimeOn(config),
              demoUrl: config.accounts.sampleUrl ?? null,
              funnel,
            },
            now,
          );
        },
      },
      // Data rights (ADR-181): deletions after their 7 days, then inactive Free orgs.
      {
        name: 'data-rights',
        everyMs: DATA_RIGHTS_EVERY_MS,
        run: async (now) => {
          const mail = {
            systemDb,
            settings: () => settings.alerting(),
            from: config.lifecycleFrom,
            log,
          };
          await runDeletions({ ...mail, victoria: victoria ?? undefined }, now);
          await runInactivity({ ...mail, invalidate: (id) => entitlements?.invalidate(id) }, now);
        },
      },
      // What happened, past each plan's days (ADR-346).
      {
        name: 'history-retention',
        everyMs: RETENTION_EVERY_MS,
        run: async (now) => {
          if (!entitlements) return;
          const gone = await pruneHistory({ systemDb, entitlements, log }, now);
          if (Object.keys(gone).length) log.info({ gone }, 'history past its retention deleted');
        },
      },
      // The funnel's 180 days (ADR-311): older events and onboarding emails are deleted.
      {
        name: 'funnel-retention',
        everyMs: FUNNEL_RETENTION_EVERY_MS,
        run: async (now) => {
          const gone = await deleteOldFunnelRows(systemDb, now);
          if (gone) log.info({ gone }, 'funnel rows past 180 days deleted');
        },
      },
      // The Cloud admin's Agents page (ADR-372): services and systems from the metrics.
      ...(victoria
        ? [
            {
              name: 'agent-facts',
              everyMs: AGENT_FACTS_EVERY_MS,
              run: agentFactsTask({ systemDb, victoria, log }),
            },
          ]
        : []),
      {
        name: 'funnel-day7',
        everyMs: DAY7_EVERY_MS,
        run: async (now) => {
          await recordDay7Active({ systemDb, funnel }, now);
        },
      },
    ]
  : [];
// Egress watch's inventory (ADR-185, ADR-192), Community and Cloud: each org this worker's
// buckets hold, inside withOrg on the app connection; the metrics through clusterForOrg.
const heldOrgs = async () =>
  (await systemDb.selectFrom('orgs').select('id').execute())
    .map((o) => o.id)
    .filter((id) => worker.holdsOrg(id));
const egress: EgressDeps | null = victoria ? { db, victoria, orgs: heldOrgs, log } : null;
const egressTasks: WorkerTask[] = egress
  ? [
      {
        name: 'egress-minute',
        everyMs: EGRESS_MINUTE_EVERY_MS,
        // One-off containers and Jobs, joined by image (ADR-368), right after: a run that was just
        // found would otherwise be a new service with a random name until the next minute.
        run: async (now) => {
          await runEgressMinute(egress, now);
          await runEgressOneOffs(egress, now);
        },
      },
      // Hourly for what was missed.
      {
        name: 'egress-one-offs-all',
        everyMs: EGRESS_ONE_OFFS_ALL_EVERY_MS,
        run: (now) => runEgressOneOffs(egress, now, true),
      },
      {
        name: 'egress-backfill',
        everyMs: EGRESS_BACKFILL_EVERY_MS,
        run: (now) => runEgressBackfill(egress, now),
      },
      {
        name: 'egress-forget',
        everyMs: EGRESS_FORGET_EVERY_MS,
        run: (now) => runEgressForget(egress, now),
      },
    ]
  : [];
// Security (SPEC §4.20), Community and Cloud: the agents' reports judged inside each org; Cloud
// also rebuilds the lists of known holes once a day (public data, no org's).
const security: SecurityDeps = {
  db,
  lists: listsSource(db),
  namespaces: () => settings.namespaces(),
  learningDays: config.securityLearningDays,
  orgs: heldOrgs,
  log,
};
const securityTasks: WorkerTask[] = [
  { name: 'security', everyMs: SECURITY_EVERY_MS, run: (now) => runSecurity(security, now) },
  ...(cloud
    ? [
        {
          name: 'security-lists',
          everyMs: LISTS_EVERY_MS,
          run: (now: number) => refreshLists({ systemDb, log }, now),
        },
      ]
    : []),
];
const causesService = new CausesService();
// The cause of an alert that sends no message: no one waits on it, so a longer budget (ADR-281).
const keepWorkOut = workerCauses(reads, causesService, KEEP_BUDGET_MS);
// A linked uptime monitor's Why (ADR-290): asked as a firing alert's likely cause is.
if (uptimeOn(config)) useUptimeWhy(workerCauses(reads, causesService));
const channelDeps = {
  db: systemDb,
  secretKey: config.secretKey,
  http,
  settings: () => settings.alerting(),
  log,
  causes: workerCauses(reads, causesService),
  // What changed around a firing alert (Pro): one line in its email (ADR-220).
  changes: workerChanges(reads),
  edition: config.edition,
  funnel,
};

// Enterprise modules (ADR-233): their alert rules and unit counts, in this process too.
const eeModules = await loadEeModules();
if (eeModules.length) {
  const host = eeHost(config, license, entitlements, log, {
    db,
    systemDb,
    secretKey: config.secretKey,
    victoria,
    notifier: null,
    eventsRetentionDays: config.eventsRetentionDays,
  });
  for (const m of eeModules) await m.worker?.(host);
  if (eeModules.some((m) => m.feature === 'network')) useNetworkEvidence();
  log.info({ modules: eeModules.map((m) => m.name) }, 'Enterprise modules loaded');
}

const worker = new AlertWorker({
  db,
  systemDb,
  database: config.databaseSystem,
  version: config.version,
  log,
  evaluators: lookupEvaluator,
  prepareOrg: async (orgId) => {
    await ensureDefaultRules(db, orgId);
    // Uptime's three rules (ADR-290), where Uptime runs.
    if (uptimeOn(config)) await ensureDefaultRules(db, orgId, UPTIME_RULES);
    // Community without a licence key never reads an entitlement or writes the anomaly rule;
    // with one, the rule follows the licence (on while it works, off when it ends).
    if (cloud || config.demoMode || (await license.configured())) {
      await ensureAnomalyRule(db, orgId, await whatChanged(orgId));
    }
  },
  victoria,
  retentionDays: config.alertRetentionDays,
  tasks: [
    { name: 'deliver', everyMs: 2_000, run: (now) => deliverDue(channelDeps, now) },
    // The cause of an alert that sends no message, kept for "Has this happened before?"
    // (ADR-279): only where the history is read (Cloud, the demo, a licence key).
    {
      name: 'keep-causes',
      everyMs: KEEP_EVERY_MS,
      run: async (now) => {
        if (cloud || config.demoMode || (await license.configured())) {
          await keepCauses(systemDb, keepWorkOut, log, now);
        }
      },
    },
    // The cause of every firing alert, kept while it fires (ADR-313): what its page shows once
    // it resolves, on every install.
    {
      name: 'record-causes',
      everyMs: RECORD_EVERY_MS,
      run: async (now) => {
        await recordCauses(systemDb, keepWorkOut, log, now);
      },
    },
    // The weekly summary (quiet alerts): Mondays 09:00–09:59 UTC, once per week and channel.
    {
      name: 'weekly-summary',
      everyMs: SUMMARY_EVERY_MS,
      run: async (now) => {
        await queueWeeklySummaries(systemDb, now);
      },
    },
    // Long-polls (20 s) only while a verification is open.
    { name: 'telegram', everyMs: 3_000, run: (now) => pollTelegramVerifications(channelDeps, now) },
    // API tokens (ADR-125): expiry, deletion after 30 days, the reminder 7 days before.
    {
      name: 'api-tokens',
      everyMs: TOKEN_JOBS_EVERY_MS,
      run: (now) =>
        runApiTokenJobs(
          { db: systemDb, settings: () => settings.alerting(), log, edition: config.edition },
          now,
        ),
    },
    // Nginx client addresses are kept 24 hours (ADR-251): in every org, both tiers.
    ...(victoria
      ? [
          {
            name: 'nginx-clients',
            everyMs: NGINX_CLIENTS_PURGE_EVERY_MS,
            run: (now: number) => purgeNginxClients({ victoria, log }, now),
          },
        ]
      : []),
    ...egressTasks,
    ...securityTasks,
    ...cloudTasks,
    // Uptime (ADR-290): Cloud and the demo. Hourly summaries, retention by plan, downgrades.
    ...(uptimeOn(config)
      ? [
          {
            name: 'uptime',
            everyMs: UPTIME_JOBS_EVERY_MS,
            run: (now: number) =>
              runUptimeJobs(
                {
                  systemDb,
                  victoria: victoria ?? undefined,
                  entitlements,
                  settings: () => settings.alerting(),
                  log,
                },
                now,
              ),
          },
        ]
      : []),
    // Measurements (ADR-296), Cloud with Uptime: an unclaimed one ends 45 days after it was
    // sent, and one whose domain used the opt-out stops.
    ...(cloud && uptimeOn(config)
      ? [
          {
            name: 'measurements',
            everyMs: UPTIME_JOBS_EVERY_MS,
            run: (now: number) =>
              new MeasurementsService({
                systemDb,
                victoria,
                entitlements,
                engine: null,
                rules: null,
                secretKey: config.secretKey,
                publicUrl: async () => null,
                log,
              }).runJobs(now),
          },
        ]
      : []),
    // Self-hosted with a licence key (ADR-232): the units it counts, and the one reminder.
    ...(cloud
      ? []
      : [
          {
            name: 'license',
            everyMs: LICENSE_JOBS_EVERY_MS,
            run: async (now: number) => {
              await runLicenseJobs(
                { db, license, settings: () => settings.alerting(), log, edition: config.edition },
                now,
              );
            },
          },
        ]),
  ],
});
const server = await worker.listen(config.host, config.workerPort).catch((err: Error) => {
  log.error({ err: err.message }, 'health endpoint failed to start');
  process.exit(1);
});
log.info({ worker: worker.id, port: config.workerPort }, 'alert-worker started');
worker.start();

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    log.info({ signal }, 'shutting down');
    server.close();
    worker
      .stop()
      .then(() => http.close())
      .then(() => reads.close())
      .then(() => db.destroy())
      .then(() => (systemDb === db ? undefined : systemDb.destroy()))
      .then(
        () => process.exit(0),
        () => process.exit(1),
      );
  });
}
