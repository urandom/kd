package tui

import (
	"sync"

	tea "charm.land/bubbletea/v2"
	"github.com/urandom/kd/ext"
	"github.com/urandom/kd/k8s"
)

// bridge connects the extension runtimes, which run on their own goroutines,
// to the Bubble Tea program. The model holds a pointer to it, so every copy of
// the model shares the same registrations.
type bridge struct {
	program *tea.Program

	mu        sync.RWMutex
	summaries map[string]ext.ObjectSummaryProvider
	actions   []ext.ObjectSelectedAction
}

func newBridge() *bridge {
	return &bridge{summaries: map[string]ext.ObjectSummaryProvider{}}
}

func (b *bridge) send(msg tea.Msg) {
	if b.program != nil {
		b.program.Send(msg)
	}
}

func (b *bridge) summary(typeName string) ext.ObjectSummaryProvider {
	b.mu.RLock()
	defer b.mu.RUnlock()
	return b.summaries[typeName]
}

func (b *bridge) selectedActions() []ext.ObjectSelectedAction {
	b.mu.RLock()
	defer b.mu.RUnlock()
	return append([]ext.ObjectSelectedAction(nil), b.actions...)
}

// options returns the extension manager options that route extension calls
// into the program.
func (b *bridge) options(client *k8s.Client) []ext.Option {
	return []ext.Option{
		ext.Client(client),
		ext.PickFrom(func(title string, choices []string) <-chan string {
			reply := make(chan string, 1)
			b.send(pickMsg{title: title, choices: choices, reply: reply})
			return reply
		}),
		ext.DisplayText(func(text string) { b.send(showTextMsg{text}) }),
		ext.DisplayObject(func(obj k8s.ObjectMetaGetter) { b.send(showObjectMsg{obj}) }),
		ext.RegisterObjectSelectAction(func(action ext.ObjectSelectedAction) {
			b.mu.Lock()
			b.actions = append(b.actions, action)
			b.mu.Unlock()
		}),
		ext.RegisterObjectSummaryProvider(func(typeName string, provider ext.ObjectSummaryProvider) {
			b.mu.Lock()
			b.summaries[typeName] = provider
			b.mu.Unlock()
		}),
	}
}
