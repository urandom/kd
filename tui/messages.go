package tui

import (
	"context"

	"github.com/urandom/kd/ext"
	"github.com/urandom/kd/k8s"
)

type clientMsg struct {
	client *k8s.Client
	err    error
}

type namespacesMsg struct {
	namespaces []string
	err        error
}

// watchMsg reports that a pod tree watcher has started for a namespace.
type watchMsg struct {
	ns     string
	events <-chan k8s.PodWatcherEvent
	cancel context.CancelFunc
	err    error
}

type treeMsg struct {
	ns     string
	events <-chan k8s.PodWatcherEvent
	tree   k8s.PodTree
	closed bool
}

// Messages for the details pane carry the generation they were requested
// for, so results for a previously selected object are dropped.

type detailsMsg struct {
	gen  int
	text string
}

type eventsMsg struct {
	gen  int
	rows [][]string
	err  error
}

type logStartMsg struct {
	gen        int
	data       <-chan []byte
	cancel     context.CancelFunc
	containers []string
	err        error
}

type logMsg struct {
	gen    int
	data   <-chan []byte
	chunk  []byte
	closed bool
}

type moreMsg struct {
	gen  int
	data ext.ObjectSelectedDataSlice
	err  error
}

// doneMsg finishes a background task started with a status bar label. fn
// is the task, so it can be retried.
type doneMsg struct {
	label string
	err   error
	fn    func() error
}

type editedMsg struct {
	path   string
	object k8s.ObjectMetaGetter
	sent   []byte
	err    error
}

type updateFailedMsg struct {
	object  k8s.ObjectMetaGetter
	edited  []byte
	message string
}

type clearFlashMsg struct {
	text string
}

// Messages sent by extensions.

type pickMsg struct {
	title   string
	choices []string
	reply   chan<- string
}

type showTextMsg struct {
	text string
}

type showObjectMsg struct {
	object k8s.ObjectMetaGetter
}
