// SPDX-License-Identifier: AGPL-3.0-only
// What the rows of the Security lab are made of (security-rows.mjs, security-rows-people.mjs):
// containers, programs, workloads and SSH's settings, as scripts for a throwaway machine.

export const lib = 'public.ecr.aws/docker/library';
export const web = `${lib}/nginx:1.29-alpine`;
export const plain = `${lib}/alpine:3.22`;

/** A container, made anew. */
export const container = (name, flags, image, cmd = '') =>
  `docker rm -f -v ${name} >/dev/null 2>&1 || true
docker run -d --name ${name} ${flags} ${image} ${cmd} >/dev/null`;
export const noContainer = (...names) =>
  `docker rm -f -v ${names.join(' ')} >/dev/null 2>&1 || true`;
/** A program as a service of its own. */
export const unit = (name, cmd) =>
  `systemctl stop ${name} 2>/dev/null || true; systemctl reset-failed ${name} 2>/dev/null || true
systemd-run --quiet --unit ${name} ${cmd}`;
export const noUnit = (...names) =>
  names.map((n) => `systemctl stop ${n} 2>/dev/null || true`).join('\n');
/** apt, one at a time: rows and the ordinary day use it at the same moment. */
export const APT =
  'DEBIAN_FRONTEND=noninteractive flock /run/lab-apt apt-get -o DPkg::Lock::Timeout=300 -qq';
export const NS = 'lab-sec';
/** Objects for the cluster, as JSON: nothing to quote. */
export const apply = (...items) => `kubectl apply -f - >/dev/null <<'JSON'
${JSON.stringify({ apiVersion: 'v1', kind: 'List', items })}
JSON`;
/** The cluster's images, fetched by `prepare`: a row doesn't wait for a download. */
export const images = new Set();
/** A workload of one container; `pod` and `container` add to their specs. */
export const app = (name, image, { container = {}, pod = {} } = {}) => {
  images.add(image);
  return {
    apiVersion: 'apps/v1',
    kind: 'Deployment',
    metadata: { name, namespace: NS },
    spec: {
      replicas: 1,
      strategy: { type: 'Recreate' },
      selector: { matchLabels: { app: name } },
      template: {
        metadata: { labels: { app: name } },
        spec: {
          terminationGracePeriodSeconds: 1,
          ...pod,
          containers: [{ name: 'main', image, imagePullPolicy: 'IfNotPresent', ...container }],
        },
      },
    },
  };
};
export const door = (name, port, type = 'NodePort') => ({
  apiVersion: 'v1',
  kind: 'Service',
  metadata: { name, namespace: NS },
  spec: { type, selector: { app: name }, ports: [{ port }] },
});
export const noApp = (...names) =>
  `kubectl -n ${NS} delete deployment,service ${names.join(' ')} --ignore-not-found --wait=false >/dev/null`;
/** One that does nothing but stay, for what is about a container's settings. */
export const idle = { command: ['sleep', '1d'] };
export const onHost = { pod: { hostNetwork: true } };
export const env = (all) =>
  Object.entries(all).map(([name, value]) => ({ name, value: String(value) }));
export const hostFolder = (path, more = {}) => ({
  container: { ...idle, volumeMounts: [{ name: 'd', mountPath: '/lab', ...more }] },
  pod: { volumes: [{ name: 'd', hostPath: { path } }] },
});

/** What cloud-init writes when a server is ordered with a password, and the reload. */
export const sshd = (vm, lines) =>
  `printf '${lines}' > /etc/ssh/sshd_config.d/50-cloud-init.conf && sshd -t && systemctl reload ${vm === 'rocky' ? 'sshd' : 'ssh'}`;
export const sshdBack = (vm) =>
  `rm -f /etc/ssh/sshd_config.d/00-keys-only.conf /etc/ssh/sshd_config.d/00-root-keys-only.conf
[ -f /opt/lab/50-cloud-init.conf ] && cp /opt/lab/50-cloud-init.conf /etc/ssh/sshd_config.d/50-cloud-init.conf || rm -f /etc/ssh/sshd_config.d/50-cloud-init.conf
sshd -t && systemctl reload ${vm === 'rocky' ? 'sshd' : 'ssh'}`;
