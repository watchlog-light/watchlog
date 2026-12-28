// SPDX-License-Identifier: AGPL-3.0-only

package wire

import (
	"context"
	"errors"
	"fmt"

	"github.com/go-logr/logr"
	appsv1 "k8s.io/api/apps/v1"
	batchv1 "k8s.io/api/batch/v1"
	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/runtime/serializer"
	"k8s.io/apimachinery/pkg/watch"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/tools/cache"
)

// Kind is one of the kinds that carry a pod's spec.
type Kind struct {
	Name     string
	Resource string
	Version  schema.GroupVersion
	New      func() runtime.Object
	NewList  func() runtime.Object
}

func kind[O any, PO interface {
	message[O]
	runtime.Object
}](gv schema.GroupVersion, name, resource string) Kind {
	return Kind{Name: name, Resource: resource, Version: gv,
		New:     func() runtime.Object { return PO(new(O)) },
		NewList: func() runtime.Object { return &List[O, PO]{} }}
}

// Kinds are all the kinds with a pod's spec that WatchLog watches.
var Kinds = []Kind{
	kind[Pod](corev1.SchemeGroupVersion, "Pod", "pods"),
	kind[Deployment](appsv1.SchemeGroupVersion, "Deployment", "deployments"),
	kind[ReplicaSet](appsv1.SchemeGroupVersion, "ReplicaSet", "replicasets"),
	kind[StatefulSet](appsv1.SchemeGroupVersion, "StatefulSet", "statefulsets"),
	kind[DaemonSet](appsv1.SchemeGroupVersion, "DaemonSet", "daemonsets"),
	kind[Job](batchv1.SchemeGroupVersion, "Job", "jobs"),
	kind[CronJob](batchv1.SchemeGroupVersion, "CronJob", "cronjobs"),
}

const (
	protobuf = runtime.ContentTypeProtobuf
	either   = runtime.ContentTypeProtobuf + "," + runtime.ContentTypeJSON
)

// NewScheme knows this package's types and no other version of them.
func NewScheme() *runtime.Scheme {
	s := runtime.NewScheme()
	for _, k := range Kinds {
		s.AddKnownTypeWithName(k.Version.WithKind(k.Name), k.New())
		s.AddKnownTypeWithName(k.Version.WithKind(k.Name+"List"), k.NewList())
		metav1.AddToGroupVersion(s, k.Version)
	}
	return s
}

// ListerWatchers read each kind from the API server into this package's types, by its name.
func ListerWatchers(cfg *rest.Config) (map[string]cache.ListerWatcher, error) {
	codecs := serializer.NewCodecFactory(NewScheme())
	http, err := rest.HTTPClientFor(cfg)
	if err != nil {
		return nil, err
	}
	out := map[string]cache.ListerWatcher{}
	for _, k := range Kinds {
		c := rest.CopyConfig(cfg)
		c.GroupVersion, c.APIPath = &k.Version, "/apis"
		if k.Version.Group == "" {
			c.APIPath = "/api"
		}
		c.NegotiatedSerializer = codecs.WithoutConversion()
		if c.ContentType == "" {
			c.ContentType, c.AcceptContentTypes = protobuf, either
		}
		client, err := rest.RESTClientForConfigAndClient(c, http)
		if err != nil {
			return nil, fmt.Errorf("%s: %w", k.Name, err)
		}
		get := func(o metav1.ListOptions) *rest.Request {
			return client.Get().Resource(k.Resource).VersionedParams(&o, metav1.ParameterCodec)
		}
		out[k.Name] = &cache.ListWatch{
			ListWithContextFunc: func(ctx context.Context, o metav1.ListOptions) (runtime.Object, error) {
				list := k.NewList()
				return list, quiet(get(o).Do(silent(ctx)).Into(list))
			},
			WatchFuncWithContext: func(ctx context.Context, o metav1.ListOptions) (watch.Interface, error) {
				o.Watch = true
				w, err := get(o).Watch(silent(ctx))
				return w, quiet(err)
			},
		}
	}
	return out, nil
}

// silent turns off what client-go logs about a request: at verbosity 8 it prints the whole
// answer. What the informers log about these kinds isn't affected.
func silent(ctx context.Context) context.Context {
	return logr.NewContext(ctx, logr.Discard())
}

// quiet drops the answer's text from an error. client-go quotes it when it isn't an API
// server's error, as from a proxy in between.
func quiet(err error) error {
	var api apierrors.APIStatus
	if !apierrors.IsUnexpectedServerError(err) || !errors.As(err, &api) {
		return err
	}
	s := api.Status()
	s.Message = fmt.Sprintf("the answer has status %d and isn't the Kubernetes API's", s.Code)
	d := *s.Details
	d.Causes = []metav1.StatusCause{{Type: metav1.CauseTypeUnexpectedServerResponse}}
	s.Details = &d
	return &apierrors.StatusError{ErrStatus: s}
}
