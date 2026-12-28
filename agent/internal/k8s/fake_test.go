// SPDX-License-Identifier: AGPL-3.0-only

package k8s

import (
	"context"
	"encoding/json"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/watch"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/tools/cache"

	"github.com/watchlog-light/watchlog/agent/internal/k8s/wire"
)

// fakeSources reads the kinds of package wire from client-go's fake: its objects are written as
// JSON and read as the agent reads the API server's.
func fakeSources(cs kubernetes.Interface) map[string]cache.ListerWatcher {
	type client struct {
		list  func(context.Context, metav1.ListOptions) (runtime.Object, error)
		watch func(context.Context, metav1.ListOptions) (watch.Interface, error)
	}
	core, apps, batch := cs.CoreV1(), cs.AppsV1(), cs.BatchV1()
	clients := map[string]client{
		"Pod":         {lister(core.Pods("").List), core.Pods("").Watch},
		"Deployment":  {lister(apps.Deployments("").List), apps.Deployments("").Watch},
		"ReplicaSet":  {lister(apps.ReplicaSets("").List), apps.ReplicaSets("").Watch},
		"StatefulSet": {lister(apps.StatefulSets("").List), apps.StatefulSets("").Watch},
		"DaemonSet":   {lister(apps.DaemonSets("").List), apps.DaemonSets("").Watch},
		"Job":         {lister(batch.Jobs("").List), batch.Jobs("").Watch},
		"CronJob":     {lister(batch.CronJobs("").List), batch.CronJobs("").Watch},
	}
	out := map[string]cache.ListerWatcher{}
	for _, k := range wire.Kinds {
		c := clients[k.Name]
		out[k.Name] = cache.ToListWatcherWithWatchListSemantics(&cache.ListWatch{
			ListWithContextFunc: func(ctx context.Context, o metav1.ListOptions) (runtime.Object, error) {
				list, err := c.list(ctx, o)
				if err != nil {
					return nil, err
				}
				return again(list, k.NewList())
			},
			WatchFuncWithContext: func(ctx context.Context, o metav1.ListOptions) (watch.Interface, error) {
				w, err := c.watch(ctx, o)
				if err != nil {
					return nil, err
				}
				return watch.Filter(w, func(e watch.Event) (watch.Event, bool) {
					obj, err := again(e.Object, k.New())
					e.Object = obj
					return e, err == nil
				}), nil
			},
		}, cs)
	}
	return out
}

func lister[L runtime.Object](list func(context.Context, metav1.ListOptions) (L, error)) func(context.Context, metav1.ListOptions) (runtime.Object, error) {
	return func(ctx context.Context, o metav1.ListOptions) (runtime.Object, error) { return list(ctx, o) }
}

func again(from, to runtime.Object) (runtime.Object, error) {
	b, err := json.Marshal(from)
	if err != nil {
		return nil, err
	}
	return to, json.Unmarshal(b, to)
}
