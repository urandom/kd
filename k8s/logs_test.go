package k8s_test

import (
	"bytes"
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/urandom/kd/k8s"
	av1 "k8s.io/api/apps/v1"
	cv1 "k8s.io/api/core/v1"
	meta "k8s.io/apimachinery/pkg/apis/meta/v1"
	rest "k8s.io/client-go/rest"
)

func TestClient_Logs(t *testing.T) {
	tests := []struct {
		name      string
		timeout   time.Duration
		object    k8s.ObjectMetaGetter
		container string
		colors    []string
		data      [][]byte
		want      [][]byte
		wantErr   bool
	}{
		{name: "no valid object"},
		{name: "no pods in object", object: k8s.NewCtrlWithPods(&av1.Deployment{}, k8s.CategoryDeployment, nil, nil)},
		{name: "pod in object - timeout", object: k8s.NewCtrlWithPods(&av1.Deployment{}, k8s.CategoryDeployment, nil, []*cv1.Pod{
			{ObjectMeta: meta.ObjectMeta{Name: "pod1"}, Status: cv1.PodStatus{
				ContainerStatuses: []cv1.ContainerStatus{{Name: "con1"}},
			}},
		}), colors: []string{"red", "blue"}, timeout: 100 * time.Millisecond},
		{name: "pod - timeout", object: &cv1.Pod{
			ObjectMeta: meta.ObjectMeta{Name: "pod1"}, Status: cv1.PodStatus{
				ContainerStatuses: []cv1.ContainerStatus{{Name: "con1"}},
			},
		}, colors: []string{"red", "blue"}, timeout: 100 * time.Millisecond},
		{name: "multi container - timeout", object: &cv1.Pod{
			ObjectMeta: meta.ObjectMeta{Name: "pod1"}, Status: cv1.PodStatus{
				ContainerStatuses: []cv1.ContainerStatus{{Name: "con1"}, {Name: "con2", LastTerminationState: cv1.ContainerState{Terminated: &cv1.ContainerStateTerminated{}}}},
			},
		}, colors: []string{"red", "blue"}, wantErr: true},
		{name: "multi container pod specified - timeout", object: &cv1.Pod{
			ObjectMeta: meta.ObjectMeta{Name: "pod1"}, Status: cv1.PodStatus{
				ContainerStatuses: []cv1.ContainerStatus{{Name: "con1"}, {Name: "con2", LastTerminationState: cv1.ContainerState{Terminated: &cv1.ContainerStateTerminated{}}}},
			},
		}, container: "con2", colors: []string{"red", "blue"}, timeout: 100 * time.Millisecond},
		{name: "multi container pod specified previous - timeout", object: &cv1.Pod{
			ObjectMeta: meta.ObjectMeta{Name: "pod1"}, Status: cv1.PodStatus{
				ContainerStatuses: []cv1.ContainerStatus{{Name: "con1"}, {Name: "con2", LastTerminationState: cv1.ContainerState{Terminated: &cv1.ContainerStateTerminated{}}}},
			},
		}, container: "previous:con2", colors: []string{"red", "blue"}, timeout: 100 * time.Millisecond},
		{name: "pod", object: &cv1.Pod{
			ObjectMeta: meta.ObjectMeta{Name: "pod1"}, Status: cv1.PodStatus{
				ContainerStatuses: []cv1.ContainerStatus{{Name: "con1"}},
			},
		}, colors: []string{"red", "blue"}, data: [][]byte{
			[]byte("2006-01-02T15:04:07Z Line 1\n"),
			[]byte("2006-01-02T15:04:05Z Line 2\n"),
		}, want: [][]byte{
			[]byte("Line 2\nLine 1\n"),
		}, timeout: 700 * time.Millisecond},
		{name: "pods in object", object: k8s.NewCtrlWithPods(&av1.Deployment{}, k8s.CategoryDeployment, nil, []*cv1.Pod{
			{ObjectMeta: meta.ObjectMeta{Name: "pod1"}, Status: cv1.PodStatus{
				ContainerStatuses: []cv1.ContainerStatus{{Name: "con1"}},
			}},
			{ObjectMeta: meta.ObjectMeta{Name: "pod2"}, Status: cv1.PodStatus{
				ContainerStatuses: []cv1.ContainerStatus{{Name: "con1"}},
			}},
		}), colors: []string{"red", "blue"}, data: [][]byte{
			[]byte("2006-01-02T15:04:07Z Line 1\n"),
			[]byte("2006-01-02T15:04:05Z Line 2\n"),
		}, want: [][]byte{
			[]byte("[red]pod1 → [white]Line 2\n[blue]pod2 → [white]Line 2\n[red]pod1 → [white]Line 1\n[blue]pod2 → [white]Line 1\n"),
		}, timeout: 700 * time.Millisecond},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Add("Content-Type", "text/plain")
				for _, b := range tt.data {
					w.Write(b)
				}
			}))
			defer ts.Close()

			c, err := k8s.NewForConfig(context.Background(), &rest.Config{Host: ts.URL})
			if err != nil {
				t.Fatal(err)
			}
			got, err := c.Logs(timeoutAfter(tt.timeout), tt.object, tt.container, tt.colors)
			if (err != nil) != tt.wantErr {
				t.Errorf("Client.Logs() error = %v, wantErr %v", err, tt.wantErr)
				return
			}
			if got == nil && tt.want == nil {
				return
			}
			for data := range got {
				var found bool
				for i := range tt.want {
					if bytes.Equal(tt.want[i], data) {
						found = true
						break
					}
				}

				if !found {
					t.Errorf("Client.Logs() = %v, want %v", data, tt.want)
				}
			}
		})
	}
}

func timeoutAfter(d time.Duration) context.Context {
	if d == 0 {
		return context.Background()
	}
	ctx, cancel := context.WithCancel(context.Background())

	time.AfterFunc(d, cancel)

	return ctx
}

func TestClient_Logs_EndedStream(t *testing.T) {
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Add("Content-Type", "text/plain")
		w.Write([]byte("2006-01-02T15:04:05Z Line 1\n"))
		w.(http.Flusher).Flush()
		// Long enough for the first line to be sent on its own.
		time.Sleep(700 * time.Millisecond)
		w.Write([]byte("2006-01-02T15:04:06Z Line 2\n"))
	}))
	defer ts.Close()

	c, err := k8s.NewForConfig(context.Background(), &rest.Config{Host: ts.URL})
	if err != nil {
		t.Fatal(err)
	}
	pod := &cv1.Pod{ObjectMeta: meta.ObjectMeta{Name: "pod1"}, Status: cv1.PodStatus{
		ContainerStatuses: []cv1.ContainerStatus{{Name: "con1"}},
	}}
	data, err := c.Logs(context.Background(), pod, "", []string{"red"})
	if err != nil {
		t.Fatal(err)
	}

	var got [][]byte
	timeout := time.After(5 * time.Second)
	for done := false; !done; {
		select {
		case chunk, open := <-data:
			if !open {
				done = true
				break
			}
			got = append(got, chunk)
		case <-timeout:
			t.Fatal("log channel was not closed after the stream ended")
		}
	}

	// Every line arrives, including those still buffered when the stream
	// ended, and earlier chunks aren't overwritten by later ones.
	want := []string{"Line 1\n", "Line 2\n"}
	if len(got) != len(want) {
		t.Fatalf("got %d chunks %q, want %q", len(got), got, want)
	}
	for i := range want {
		if string(got[i]) != want[i] {
			t.Errorf("chunk %d = %q, want %q", i, got[i], want[i])
		}
	}
}
