// SPDX-License-Identifier: AGPL-3.0-only

package k8s

import (
	"testing"
	"time"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

// A container that ended says when, in its current state and in its last one: what it wrote last
// is compared with that moment (ADR-338). One that never ended says nothing.
func TestContainerStatusesFinishedAt(t *testing.T) {
	end := time.Date(2026, 12, 27, 10, 0, 0, 0, time.UTC)
	over := corev1.ContainerState{Terminated: &corev1.ContainerStateTerminated{
		ExitCode: 1, Reason: "Error", FinishedAt: metav1.NewTime(end),
	}}
	got := containerStatuses([]corev1.ContainerStatus{
		{Name: "job", State: over},
		{Name: "web", State: corev1.ContainerState{Running: &corev1.ContainerStateRunning{}}, LastTerminationState: over},
		{Name: "odd", State: corev1.ContainerState{Terminated: &corev1.ContainerStateTerminated{ExitCode: 1}}},
	}, false)
	if len(got) != 3 {
		t.Fatalf("got %d statuses, want 3", len(got))
	}
	if f := got[0].FinishedAt; f == nil || !f.Equal(end) {
		t.Errorf("a terminated container's finished_at = %v, want %v", f, end)
	}
	if got[1].FinishedAt != nil || got[1].LastTermination == nil || !got[1].LastTermination.FinishedAt.Equal(end) {
		t.Errorf("a running container = %+v, want only its last termination's end", got[1])
	}
	if got[2].FinishedAt != nil {
		t.Errorf("an end the kubelet doesn't know = %v, want none", got[2].FinishedAt)
	}
}
