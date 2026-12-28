// SPDX-License-Identifier: AGPL-3.0-only

// Package wire decodes the Kubernetes objects that carry a pod's spec into types that have no
// place for an environment (ADR-343). The API server sends whole objects, so a value written out
// in a container (`env: value:`), and kubectl's copy of the manifest in an annotation, are in its
// answer. client-go's own types would hold them until the cache's transform drops them; here they
// stay in the raw answer: the decoder steps over every field that isn't named in this file.
//
// Both encodings the API server speaks are read: protobuf, which is asked for, and JSON.
package wire

import (
	"encoding/json"
	"errors"
	"maps"
	"slices"

	"google.golang.org/protobuf/encoding/protowire"
	appsv1 "k8s.io/api/apps/v1"
	batchv1 "k8s.io/api/batch/v1"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/types"

	"github.com/watchlog-light/watchlog/agent/internal/security/fetch"
)

// The annotations that are decoded (ADR-053): the rollout's revision, the static pod's config
// hash that the node agent sees in cgroup paths, the six that say a pod's own metrics may be read
// (ADR-236), and the mark the API server sets at the end of a watch's first list.
type annotations struct {
	Revision     *string `json:"deployment.kubernetes.io/revision"`
	Mirror       *string `json:"kubernetes.io/config.mirror"`
	Scrape       *string `json:"watchlog.io/scrape"`
	ScrapePort   *string `json:"watchlog.io/port"`
	ScrapePath   *string `json:"watchlog.io/path"`
	PromScrape   *string `json:"prometheus.io/scrape"`
	PromPort     *string `json:"prometheus.io/port"`
	PromPath     *string `json:"prometheus.io/path"`
	InitialsDone *string `json:"k8s.io/initial-events-end"`
}

func (a *annotations) each(f func(key string, value **string)) {
	f("deployment.kubernetes.io/revision", &a.Revision)
	f("kubernetes.io/config.mirror", &a.Mirror)
	f("watchlog.io/scrape", &a.Scrape)
	f("watchlog.io/port", &a.ScrapePort)
	f("watchlog.io/path", &a.ScrapePath)
	f("prometheus.io/scrape", &a.PromScrape)
	f("prometheus.io/port", &a.PromPort)
	f("prometheus.io/path", &a.PromPath)
	f(metav1.InitialEventsAnnotationKey, &a.InitialsDone)
}

func (a *annotations) asMap() map[string]string {
	var out map[string]string
	a.each(func(key string, v **string) {
		if *v != nil {
			if out == nil {
				out = map[string]string{}
			}
			out[key] = **v
		}
	})
	return out
}

// Meta is an object's metadata with the annotations above only.
type Meta struct{ metav1.ObjectMeta }

// UnmarshalJSON implements json.Unmarshaler.
func (m *Meta) UnmarshalJSON(b []byte) error {
	var in struct {
		Name              string                  `json:"name"`
		Namespace         string                  `json:"namespace"`
		UID               types.UID               `json:"uid"`
		ResourceVersion   string                  `json:"resourceVersion"`
		Generation        int64                   `json:"generation"`
		CreationTimestamp metav1.Time             `json:"creationTimestamp"`
		DeletionTimestamp *metav1.Time            `json:"deletionTimestamp"`
		Labels            map[string]string       `json:"labels"`
		Annotations       annotations             `json:"annotations"`
		OwnerReferences   []metav1.OwnerReference `json:"ownerReferences"`
	}
	if err := json.Unmarshal(b, &in); err != nil {
		return err
	}
	m.ObjectMeta = metav1.ObjectMeta{Name: in.Name, Namespace: in.Namespace, UID: in.UID, ResourceVersion: in.ResourceVersion,
		Generation: in.Generation, CreationTimestamp: in.CreationTimestamp, DeletionTimestamp: in.DeletionTimestamp,
		Labels: in.Labels, Annotations: in.Annotations.asMap(), OwnerReferences: in.OwnerReferences}
	return nil
}

// Unmarshal reads a protobuf ObjectMeta.
func (m *Meta) Unmarshal(b []byte) error {
	var notes annotations
	err := fields(b, func(num protowire.Number, v []byte, n uint64) error {
		switch num {
		case 1:
			m.Name = string(v)
		case 3:
			m.Namespace = string(v)
		case 5:
			m.UID = types.UID(v)
		case 6:
			m.ResourceVersion = string(v)
		case 7:
			m.Generation = int64(n) //nolint:gosec // protobuf's int64 as a varint
		case 8:
			return m.CreationTimestamp.Unmarshal(v)
		case 9:
			m.DeletionTimestamp = &metav1.Time{}
			return m.DeletionTimestamp.Unmarshal(v)
		case 11:
			key, value, err := entry(v)
			if err != nil {
				return err
			}
			if m.Labels == nil {
				m.Labels = map[string]string{}
			}
			m.Labels[string(key)] = string(value)
		case 12:
			// The value stays bytes of the answer until its key is one that is kept.
			key, value, err := entry(v)
			if err != nil {
				return err
			}
			notes.each(func(kept string, to **string) {
				if kept == string(key) {
					s := string(value)
					*to = &s
				}
			})
		case 13:
			var o metav1.OwnerReference
			if err := o.Unmarshal(v); err != nil {
				return err
			}
			m.OwnerReferences = append(m.OwnerReferences, o)
		}
		return nil
	})
	m.Annotations = notes.asMap()
	return err
}

// Container is a container without its environment, command, arguments, probes and hooks (of a
// CronJob's the command is read for one word, see Fetches).
type Container struct {
	Name      string                      `json:"name"`
	Image     string                      `json:"image"`
	Ports     []corev1.ContainerPort      `json:"ports"`
	Resources corev1.ResourceRequirements `json:"resources"`
	// Mounts and Power are Security's (ADR-348): which of the node's folders it has, and
	// whether it may do everything there.
	Mounts []Mount `json:"volumeMounts"`
	Power  Power   `json:"securityContext"`
}

// Mount is a volume a container has.
type Mount struct {
	Name     string `json:"name"`
	ReadOnly bool   `json:"readOnly"`
	SubPath  string `json:"subPath"`
}

// Unmarshal reads a protobuf VolumeMount.
func (m *Mount) Unmarshal(b []byte) error {
	return fields(b, func(num protowire.Number, v []byte, n uint64) error {
		switch num {
		case 1:
			m.Name = string(v)
		case 2:
			m.ReadOnly = n != 0
		case 4:
			m.SubPath = string(v)
		}
		return nil
	})
}

// Power is the one setting that is read of a container's security context.
type Power struct {
	Privileged *bool `json:"privileged"`
}

// Unmarshal reads a protobuf SecurityContext.
func (p *Power) Unmarshal(b []byte) error {
	return fields(b, func(num protowire.Number, _ []byte, n uint64) error {
		if num == 2 {
			p.Privileged = flag(n)
		}
		return nil
	})
}

// Unmarshal reads a protobuf Container.
func (c *Container) Unmarshal(b []byte) error {
	return fields(b, func(num protowire.Number, v []byte, _ uint64) error {
		switch num {
		case 1:
			c.Name = string(v)
		case 2:
			c.Image = string(v)
		case 6:
			return add(&c.Ports, v)
		case 8:
			return c.Resources.Unmarshal(v)
		case 9:
			return add(&c.Mounts, v)
		case 15:
			return c.Power.Unmarshal(v)
		}
		return nil
	})
}

// Volume is a volume's name and its claim or the node's folder, if it is one.
type Volume struct {
	Name  string                                    `json:"name"`
	Claim *corev1.PersistentVolumeClaimVolumeSource `json:"persistentVolumeClaim"`
	Host  *corev1.HostPathVolumeSource              `json:"hostPath"`
}

// Unmarshal reads a protobuf Volume.
func (o *Volume) Unmarshal(b []byte) error {
	return fields(b, func(num protowire.Number, v []byte, _ uint64) error {
		switch num {
		case 1:
			o.Name = string(v)
		case 2: // volumeSource, whose hostPath is field 1 and persistentVolumeClaim 10
			return fields(v, func(num protowire.Number, v []byte, _ uint64) error {
				switch num {
				case 1:
					o.Host = &corev1.HostPathVolumeSource{}
					return o.Host.Unmarshal(v)
				case 10:
					o.Claim = &corev1.PersistentVolumeClaimVolumeSource{}
					return o.Claim.Unmarshal(v)
				}
				return nil
			})
		}
		return nil
	})
}

// PodSpec is what WatchLog uses of a pod's spec.
type PodSpec struct {
	NodeName       string      `json:"nodeName"`
	HostNetwork    bool        `json:"hostNetwork"`
	Containers     []Container `json:"containers"`
	InitContainers []Container `json:"initContainers"`
	Volumes        []Volume    `json:"volumes"`
}

// Unmarshal reads a protobuf PodSpec.
func (s *PodSpec) Unmarshal(b []byte) error {
	return fields(b, func(num protowire.Number, v []byte, n uint64) error {
		switch num {
		case 1:
			return add(&s.Volumes, v)
		case 2:
			return add(&s.Containers, v)
		case 10:
			s.NodeName = string(v)
		case 11:
			s.HostNetwork = n != 0
		case 20:
			return add(&s.InitContainers, v)
		}
		return nil
	})
}

func containers(cs []Container) []corev1.Container {
	var out []corev1.Container
	for _, c := range cs {
		one := corev1.Container{Name: c.Name, Image: c.Image, Ports: c.Ports, Resources: c.Resources}
		for _, m := range c.Mounts {
			one.VolumeMounts = append(one.VolumeMounts, corev1.VolumeMount{Name: m.Name, ReadOnly: m.ReadOnly, SubPath: m.SubPath})
		}
		if c.Power.Privileged != nil {
			one.SecurityContext = &corev1.SecurityContext{Privileged: c.Power.Privileged}
		}
		out = append(out, one)
	}
	return out
}

func (s PodSpec) core() corev1.PodSpec {
	out := corev1.PodSpec{NodeName: s.NodeName, HostNetwork: s.HostNetwork,
		Containers: containers(s.Containers), InitContainers: containers(s.InitContainers)}
	for _, v := range s.Volumes {
		out.Volumes = append(out.Volumes, corev1.Volume{Name: v.Name, VolumeSource: corev1.VolumeSource{PersistentVolumeClaim: v.Claim, HostPath: v.Host}})
	}
	return out
}

// PodTemplate is a workload's template for its pods.
type PodTemplate struct {
	Meta Meta    `json:"metadata"`
	Spec PodSpec `json:"spec"`
}

// Unmarshal reads a protobuf PodTemplateSpec.
func (t *PodTemplate) Unmarshal(b []byte) error {
	return fields(b, func(num protowire.Number, v []byte, _ uint64) error {
		switch num {
		case 1:
			return t.Meta.Unmarshal(v)
		case 2:
			return t.Spec.Unmarshal(v)
		}
		return nil
	})
}

func (t PodTemplate) core() corev1.PodTemplateSpec {
	return corev1.PodTemplateSpec{ObjectMeta: t.Meta.ObjectMeta, Spec: t.Spec.core()}
}

// DeploymentSpec is what WatchLog uses of a Deployment's spec.
type DeploymentSpec struct {
	Replicas *int32                    `json:"replicas"`
	Strategy appsv1.DeploymentStrategy `json:"strategy"`
	Template PodTemplate               `json:"template"`
}

// Unmarshal reads a protobuf DeploymentSpec.
func (s *DeploymentSpec) Unmarshal(b []byte) error {
	return fields(b, func(num protowire.Number, v []byte, n uint64) error {
		switch num {
		case 1:
			s.Replicas = number(n)
		case 3:
			return s.Template.Unmarshal(v)
		case 4:
			return s.Strategy.Unmarshal(v)
		}
		return nil
	})
}

// StatefulSetSpec is what WatchLog uses of a StatefulSet's spec.
type StatefulSetSpec struct {
	Replicas    *int32      `json:"replicas"`
	ServiceName string      `json:"serviceName"`
	Template    PodTemplate `json:"template"`
}

// Unmarshal reads a protobuf StatefulSetSpec.
func (s *StatefulSetSpec) Unmarshal(b []byte) error {
	return fields(b, func(num protowire.Number, v []byte, n uint64) error {
		switch num {
		case 1:
			s.Replicas = number(n)
		case 3:
			return s.Template.Unmarshal(v)
		case 5:
			s.ServiceName = string(v)
		}
		return nil
	})
}

// DaemonSetSpec is what WatchLog uses of a DaemonSet's spec.
type DaemonSetSpec struct {
	Template PodTemplate `json:"template"`
}

// Unmarshal reads a protobuf DaemonSetSpec.
func (s *DaemonSetSpec) Unmarshal(b []byte) error {
	return fields(b, func(num protowire.Number, v []byte, _ uint64) error {
		if num == 2 {
			return s.Template.Unmarshal(v)
		}
		return nil
	})
}

// JobSpec is what WatchLog uses of a Job's spec: not its template.
type JobSpec struct {
	Parallelism  *int32 `json:"parallelism"`
	Completions  *int32 `json:"completions"`
	BackoffLimit *int32 `json:"backoffLimit"`
	Suspend      *bool  `json:"suspend"`
}

// Unmarshal reads a protobuf JobSpec.
func (s *JobSpec) Unmarshal(b []byte) error {
	return fields(b, func(num protowire.Number, _ []byte, n uint64) error {
		switch num {
		case 1:
			s.Parallelism = number(n)
		case 2:
			s.Completions = number(n)
		case 7:
			s.BackoffLimit = number(n)
		case 10:
			s.Suspend = flag(n)
		}
		return nil
	})
}

// CronJobSpec is what WatchLog uses of a CronJob's spec: of its Job's template one word.
type CronJobSpec struct {
	Schedule string  `json:"schedule"`
	TimeZone *string `json:"timeZone"`
	Suspend  *bool   `json:"suspend"`
	Job      Fetches `json:"jobTemplate"`
}

// Unmarshal reads a protobuf CronJobSpec.
func (s *CronJobSpec) Unmarshal(b []byte) error {
	return fields(b, func(num protowire.Number, v []byte, n uint64) error {
		switch num {
		case 1:
			s.Schedule = string(v)
		case 4:
			s.Suspend = flag(n)
		case 5:
			return s.Job.Unmarshal(v)
		case 8:
			zone := string(v)
			s.TimeZone = &zone
		}
		return nil
	})
}

// Fetches says what a CronJob's containers do with something they download (ADR-354): "runs",
// "temp" or "saves", else "". Their commands are read for that word while the answer is decoded,
// and none of them is kept.
type Fetches string

// FetchesAnnotation has the word on the object that the cache gets: client-go's type has no other
// place for it. It is never read from the cluster.
const FetchesAnnotation = "watchlog.io/fetches"

// see adds a container's command and its arguments.
func (f *Fetches) see(command []string) {
	switch how := fetch.Args(command); {
	case how == "":
	case *f == "", how == fetch.Runs, how == fetch.Temp && *f == fetch.Saves:
		*f = Fetches(how)
	}
}

// Unmarshal reads a protobuf JobTemplateSpec: its spec 2, there the pods' template 6, there the
// spec 2 with its containers 2 and init containers 20, and of each the command 3 and arguments 4.
func (f *Fetches) Unmarshal(b []byte) error {
	in := func(b []byte, wanted func(num protowire.Number) bool, next func(v []byte) error) error {
		return fields(b, func(num protowire.Number, v []byte, _ uint64) error {
			if wanted(num) {
				return next(v)
			}
			return nil
		})
	}
	only := func(n protowire.Number) func(protowire.Number) bool {
		return func(num protowire.Number) bool { return num == n }
	}
	return in(b, only(2), func(job []byte) error {
		return in(job, only(6), func(template []byte) error {
			return in(template, only(2), func(pod []byte) error {
				return in(pod, func(num protowire.Number) bool { return num == 2 || num == 20 }, func(container []byte) error {
					var command, args []string
					err := fields(container, func(num protowire.Number, v []byte, _ uint64) error {
						switch num {
						case 3:
							command = append(command, string(v))
						case 4:
							args = append(args, string(v))
						}
						return nil
					})
					f.see(append(command, args...))
					return err
				})
			})
		})
	})
}

// UnmarshalJSON reads the same of its JSON form.
func (f *Fetches) UnmarshalJSON(b []byte) error {
	type container struct {
		Command []string `json:"command"`
		Args    []string `json:"args"`
	}
	var t struct {
		Spec struct {
			Template struct {
				Spec struct {
					Containers     []container `json:"containers"`
					InitContainers []container `json:"initContainers"`
				} `json:"spec"`
			} `json:"template"`
		} `json:"spec"`
	}
	err := json.Unmarshal(b, &t)
	for _, c := range slices.Concat(t.Spec.Template.Spec.Containers, t.Spec.Template.Spec.InitContainers) {
		f.see(append(c.Command, c.Args...))
	}
	return err
}

// Nothing is a part of an object that isn't used: a ReplicaSet is only read for its owner.
type Nothing struct{}

// Unmarshal reads nothing.
func (*Nothing) Unmarshal([]byte) error { return nil }

// message is a pointer to a type that reads its own protobuf form.
type message[T any] interface {
	*T
	Unmarshal([]byte) error
}

// Object is an object with its spec and status in the types given.
type Object[S, T any, PS message[S], PT message[T]] struct {
	metav1.TypeMeta `json:",inline"`
	Meta            Meta `json:"metadata"`
	Spec            S    `json:"spec"`
	Status          T    `json:"status"`
}

// The objects that carry a pod's spec.
type (
	Pod         = Object[PodSpec, corev1.PodStatus, *PodSpec, *corev1.PodStatus]
	Deployment  = Object[DeploymentSpec, appsv1.DeploymentStatus, *DeploymentSpec, *appsv1.DeploymentStatus]
	ReplicaSet  = Object[Nothing, Nothing, *Nothing, *Nothing]
	StatefulSet = Object[StatefulSetSpec, appsv1.StatefulSetStatus, *StatefulSetSpec, *appsv1.StatefulSetStatus]
	DaemonSet   = Object[DaemonSetSpec, appsv1.DaemonSetStatus, *DaemonSetSpec, *appsv1.DaemonSetStatus]
	Job         = Object[JobSpec, batchv1.JobStatus, *JobSpec, *batchv1.JobStatus]
	CronJob     = Object[CronJobSpec, batchv1.CronJobStatus, *CronJobSpec, *batchv1.CronJobStatus]
)

// GetObjectMeta implements metav1.ObjectMetaAccessor.
func (o *Object[S, T, PS, PT]) GetObjectMeta() metav1.Object { return &o.Meta.ObjectMeta }

// DeepCopyObject implements runtime.Object. The copy shares what the object points to: objects
// of this package are read once, turned into client-go's type and dropped.
func (o *Object[S, T, PS, PT]) DeepCopyObject() runtime.Object {
	c := *o
	return &c
}

// Reset empties the object; the protobuf decoder calls it first.
func (o *Object[S, T, PS, PT]) Reset() { *o = Object[S, T, PS, PT]{} }

// Unmarshal reads the protobuf form that every kind here shares: metadata 1, spec 2, status 3.
func (o *Object[S, T, PS, PT]) Unmarshal(b []byte) error {
	return fields(b, func(num protowire.Number, v []byte, _ uint64) error {
		switch num {
		case 1:
			return o.Meta.Unmarshal(v)
		case 2:
			return PS(&o.Spec).Unmarshal(v)
		case 3:
			return PT(&o.Status).Unmarshal(v)
		}
		return nil
	})
}

// List is a list of one kind.
type List[O any, PO message[O]] struct {
	metav1.TypeMeta `json:",inline"`
	metav1.ListMeta `json:"metadata"`
	Items           []O `json:"items"`
}

// DeepCopyObject implements runtime.Object; see Object's.
func (l *List[O, PO]) DeepCopyObject() runtime.Object {
	c := *l
	c.Items = slices.Clone(l.Items)
	return &c
}

// Reset empties the list.
func (l *List[O, PO]) Reset() { *l = List[O, PO]{} }

// Unmarshal reads the protobuf form of a list: metadata 1, items 2.
func (l *List[O, PO]) Unmarshal(b []byte) error {
	return fields(b, func(num protowire.Number, v []byte, _ uint64) error {
		switch num {
		case 1:
			return l.ListMeta.Unmarshal(v)
		case 2:
			return add[O, PO](&l.Items, v)
		}
		return nil
	})
}

// Core turns an object of this package into client-go's type, for the cache's transform; false
// for any other.
func Core(obj any) (any, bool) {
	switch o := obj.(type) {
	case *Pod:
		return &corev1.Pod{ObjectMeta: o.Meta.ObjectMeta, Spec: o.Spec.core(), Status: o.Status}, true
	case *Deployment:
		return &appsv1.Deployment{ObjectMeta: o.Meta.ObjectMeta, Status: o.Status,
			Spec: appsv1.DeploymentSpec{Replicas: o.Spec.Replicas, Strategy: o.Spec.Strategy, Template: o.Spec.Template.core()}}, true
	case *ReplicaSet:
		return &appsv1.ReplicaSet{ObjectMeta: o.Meta.ObjectMeta}, true
	case *StatefulSet:
		return &appsv1.StatefulSet{ObjectMeta: o.Meta.ObjectMeta, Status: o.Status,
			Spec: appsv1.StatefulSetSpec{Replicas: o.Spec.Replicas, ServiceName: o.Spec.ServiceName, Template: o.Spec.Template.core()}}, true
	case *DaemonSet:
		return &appsv1.DaemonSet{ObjectMeta: o.Meta.ObjectMeta, Status: o.Status,
			Spec: appsv1.DaemonSetSpec{Template: o.Spec.Template.core()}}, true
	case *Job:
		return &batchv1.Job{ObjectMeta: o.Meta.ObjectMeta, Status: o.Status,
			Spec: batchv1.JobSpec{Parallelism: o.Spec.Parallelism, Completions: o.Spec.Completions,
				BackoffLimit: o.Spec.BackoffLimit, Suspend: o.Spec.Suspend}}, true
	case *CronJob:
		m := o.Meta.ObjectMeta
		if o.Spec.Job != "" {
			m.Annotations = maps.Clone(m.Annotations)
			if m.Annotations == nil {
				m.Annotations = map[string]string{}
			}
			m.Annotations[FetchesAnnotation] = string(o.Spec.Job)
		}
		return &batchv1.CronJob{ObjectMeta: m, Status: o.Status,
			Spec: batchv1.CronJobSpec{Schedule: o.Spec.Schedule, TimeZone: o.Spec.TimeZone, Suspend: o.Spec.Suspend}}, true
	}
	return obj, false
}

// errWire says only that the bytes are wrong, never which bytes.
var errWire = errors.New("not a valid protobuf message")

// fields calls f for each field of a message: v for a length-delimited one, n for a number.
// Both point into the answer; f copies what it keeps.
func fields(b []byte, f func(num protowire.Number, v []byte, n uint64) error) error {
	for len(b) > 0 {
		num, typ, size := protowire.ConsumeTag(b)
		if size < 0 {
			return errWire
		}
		b = b[size:]
		var v []byte
		var n uint64
		switch typ {
		case protowire.VarintType:
			n, size = protowire.ConsumeVarint(b)
		case protowire.BytesType:
			v, size = protowire.ConsumeBytes(b)
		default:
			size = protowire.ConsumeFieldValue(num, typ, b)
		}
		if size < 0 {
			return errWire
		}
		b = b[size:]
		if err := f(num, v, n); err != nil {
			return err
		}
	}
	return nil
}

// entry reads one entry of a map of strings.
func entry(b []byte) (key, value []byte, err error) {
	err = fields(b, func(num protowire.Number, v []byte, _ uint64) error {
		switch num {
		case 1:
			key = v
		case 2:
			value = v
		}
		return nil
	})
	return key, value, err
}

func add[T any, PT message[T]](to *[]T, b []byte) error {
	var one T
	if err := PT(&one).Unmarshal(b); err != nil {
		return err
	}
	*to = append(*to, one)
	return nil
}

func number(n uint64) *int32 {
	v := int32(n) //nolint:gosec // protobuf's int32 as a varint
	return &v
}

func flag(n uint64) *bool {
	v := n != 0
	return &v
}
