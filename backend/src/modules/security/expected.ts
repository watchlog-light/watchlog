// SPDX-License-Identifier: AGPL-3.0-only
// What has power over its machine because that is its job (SPEC §4.20): the cluster's network and
// storage drivers, the runtime's own pods, well-known collectors, WatchLog's own agents. They are
// left out of the checks on containers; docs/site/security-checks.md names them. An image's name
// is the operator's word, not proof, so nothing that looks for a break-in may lean on this list.

/** Namespaces of a cluster's own machinery, beside the ones set as system namespaces. */
const NAMESPACES =
  /^(calico-(system|apiserver)|tigera-operator|cilium(-secrets)?|kube-flannel|kube-router|metallb-system|longhorn-system|rook-ceph|openebs|gpu-operator|nvidia-gpu-operator|gke-.+|gmp-(system|public)|aks-.+|amazon-.+|openshift(-.+)?|cattle-.+|fleet-.+|kubelet-serving-cert-approver|kube-(system|public|node-lease))$/;

/** Images whose work is the machine itself: drivers, and collectors of what a machine does. */
const IMAGES =
  /(^|\/)(node-exporter|cadvisor|promtail|alloy|fluent-bit|fluentd(-kubernetes-daemonset)?|filebeat|metricbeat|vector|kube-vip|k8s-device-plugin|kube-proxy|csi-[a-z0-9-]+|[a-z0-9-]+-csi-[a-z0-9-]+|node-driver-registrar|livenessprobe|pause)$/;

/** An image's name without its registry, tag and digest. */
const repository = (image: string) => image.replace(/@.*$/, '').replace(/:[^/:]*$/, '');

/** Whether a pod's namespace is the cluster's own. */
export const machineryNamespace = (ns: string) => NAMESPACES.test(ns);

/** Whether an image is one of those whose work is the machine. */
export const machineryImage = (image: string | undefined) =>
  !!image && IMAGES.test(repository(image));

/**
 * Where an image comes from: its registry and owner ("ghcr.io/someone", "docker.io/bitnami",
 * "quay.io/prometheus"), or a registry of one's own by its host alone. Null for the ones every
 * Linux and cluster uses: Docker's official images, a name without an owner (which also is what
 * an image built on the machine looks like), Kubernetes' own registry.
 */
export function imagePlace(image: string | undefined): string | null {
  if (!image) return null;
  const parts = repository(image).split('/');
  const host =
    parts.length > 1 && /[.:]|^localhost$/.test(parts[0]!) ? parts.shift()! : 'docker.io';
  if (host === 'docker.io' || host === 'index.docker.io' || host === 'registry-1.docker.io') {
    return parts.length < 2 || parts[0] === 'library' ? null : `docker.io/${parts[0]}`;
  }
  if (host === 'registry.k8s.io' || host === 'k8s.gcr.io' || host.startsWith('localhost'))
    return null;
  // Registries many people share: the owner is part of the place.
  const shared =
    /^(ghcr\.io|quay\.io|gcr\.io|[a-z]+\.gcr\.io|public\.ecr\.aws|registry\.gitlab\.com|[a-z0-9-]+-docker\.pkg\.dev)$/;
  if (!shared.test(host) || parts.length < 2) return host;
  // Amazon's copy of Docker's official images.
  if (host === 'public.ecr.aws' && parts[0] === 'docker') {
    return parts[1] === 'library' || parts.length < 3 ? null : `${host}/docker/${parts[1]}`;
  }
  return `${host}/${parts[0]}`;
}
