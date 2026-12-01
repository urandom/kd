package tui

import (
	"context"
	"errors"
	"fmt"
	"log"
	"strings"
	"time"

	tea "charm.land/bubbletea/v2"
	"github.com/urandom/kd/ext"
	"github.com/urandom/kd/k8s"
	"github.com/urandom/kd/markup"
	"k8s.io/apimachinery/pkg/util/duration"
	"sigs.k8s.io/yaml"
)

var logColors = []string{"yellow", "aqua", "chartreuse"}

func loadClient(factory func() (*k8s.Client, error)) tea.Cmd {
	return func() tea.Msg {
		log.Println("Creating k8s client")
		client, err := factory()
		return clientMsg{client, err}
	}
}

func loadNamespaces(client *k8s.Client) tea.Cmd {
	return func() tea.Msg {
		log.Println("Getting cluster namespaces")
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		namespaces, err := client.Namespaces(ctx)
		return namespacesMsg{namespaces, err}
	}
}

func watchPods(client *k8s.Client, ns string) tea.Cmd {
	return func() tea.Msg {
		log.Printf("Getting pod tree for namespace %q", ns)
		ctx, cancel := context.WithCancel(context.Background())
		events, err := client.PodTreeWatcher(ctx, ns)
		if err != nil {
			cancel()
		}
		return watchMsg{ns: ns, events: events, cancel: cancel, err: err}
	}
}

// nextTree waits for the next update from a pod tree watcher.
func nextTree(ns string, events <-chan k8s.PodWatcherEvent) tea.Cmd {
	return func() tea.Msg {
		ev, open := <-events
		return treeMsg{ns: ns, events: events, tree: ev.Tree, closed: !open}
	}
}

func loadDetails(gen int, object k8s.ObjectMetaGetter, b *bridge) tea.Cmd {
	return func() tea.Msg {
		if c, ok := object.(k8s.Controller); ok {
			object = c.Controller()
		}
		data, err := yaml.Marshal(object)
		if err != nil {
			return detailsMsg{gen, err.Error()}
		}
		var text strings.Builder
		text.WriteString("[greenyellow::b]Summary\n=======\n\n")
		printObjectSummary(&text, object, b.summary)
		text.WriteString("[greenyellow::b]Object\n======\n\n[-::-]")
		text.WriteString(markup.Escape(string(data)))
		return detailsMsg{gen, markup.Render(text.String())}
	}
}

func loadEvents(gen int, client *k8s.Client, object k8s.ObjectMetaGetter) tea.Cmd {
	return func() tea.Msg {
		log.Printf("Getting events for object %s", object.GetObjectMeta().GetName())
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		list, err := client.Events(ctx, object)
		if err != nil {
			return eventsMsg{gen: gen, err: err}
		}
		rows := make([][]string, 0, len(list))
		for _, event := range list {
			age := duration.HumanDuration(time.Since(event.FirstTimestamp.Time))
			if event.Count > 1 {
				last := duration.HumanDuration(time.Since(event.LastTimestamp.Time))
				age = fmt.Sprintf("%s (x%d since %s)", last, event.Count, age)
			}
			from := event.Source.Component
			if len(event.Source.Host) > 0 {
				from += ", " + event.Source.Host
			}
			rows = append(rows, []string{event.Type, event.Reason, age, from, strings.TrimSpace(event.Message)})
		}
		return eventsMsg{gen: gen, rows: rows}
	}
}

func startLogs(gen int, client *k8s.Client, object k8s.ObjectMetaGetter, container string) tea.Cmd {
	return func() tea.Msg {
		log.Println("Getting logs")
		ctx, cancel := context.WithCancel(context.Background())
		data, err := client.Logs(ctx, object, container, logColors)
		if err != nil {
			cancel()
			var multi k8s.ErrMultipleContainers
			if errors.As(err, &multi) {
				return logStartMsg{gen: gen, containers: multi.Containers}
			}
			return logStartMsg{gen: gen, err: err}
		}
		return logStartMsg{gen: gen, data: data, cancel: cancel}
	}
}

func nextLog(gen int, data <-chan []byte) tea.Cmd {
	return func() tea.Msg {
		chunk, open := <-data
		return logMsg{gen: gen, data: data, chunk: chunk, closed: !open}
	}
}

// loadMoreActions asks the extensions which actions apply to object.
func loadMoreActions(gen int, object k8s.ObjectMetaGetter, b *bridge) tea.Cmd {
	actions := b.selectedActions()
	if len(actions) == 0 {
		return nil
	}
	return func() tea.Msg {
		if c, ok := object.(k8s.Controller); ok {
			object = c.Controller()
		}
		var valid ext.ObjectSelectedDataSlice
		for _, action := range actions {
			data, err := action(object)
			if err != nil {
				return moreMsg{gen: gen, err: err}
			}
			if data.Valid() {
				valid = append(valid, data)
			}
		}
		valid.SortByLabel()
		return moreMsg{gen: gen, data: valid}
	}
}

func deleteObject(client *k8s.Client, object k8s.ObjectMetaGetter) func() error {
	return func() error {
		ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
		defer cancel()
		err := client.DeleteObject(ctx, object, time.Minute)
		var unsupported k8s.UnsupportedObjectError
		if errors.As(err, &unsupported) {
			return fmt.Errorf("delete not supported on %s: %w", unsupported.TypeName, err)
		}
		return err
	}
}

func scaleDeployment(client *k8s.Client, c k8s.Controller, replicas int) func() error {
	return func() error {
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		return client.ScaleDeployment(ctx, c, replicas)
	}
}

func flashCmd(text string) tea.Cmd {
	return tea.Tick(5*time.Second, func(time.Time) tea.Msg { return clearFlashMsg{text} })
}
