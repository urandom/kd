package ui

import (
	"sync"

	"github.com/rivo/tview"
)

// App wraps tview.Application so that QueueUpdate and QueueUpdateDraw return
// immediately instead of waiting for the event loop to run f. tview's versions
// block, which deadlocks when called from the event loop itself (input
// handlers, tree callbacks, other queued updates). Updates still run in the
// order they were queued.
type App struct {
	*tview.Application

	mu      sync.Mutex
	pending []func()
	signal  chan struct{}
}

func NewApp() *App {
	a := &App{Application: tview.NewApplication(), signal: make(chan struct{}, 1)}
	go a.forward()
	return a
}

// QueueUpdate schedules f to run on the event loop without waiting for it.
func (a *App) QueueUpdate(f func()) *App {
	a.enqueue(func() { a.Application.QueueUpdate(f) })
	return a
}

// QueueUpdateDraw schedules f to run on the event loop, followed by a redraw,
// without waiting for it.
func (a *App) QueueUpdateDraw(f func()) *App {
	a.enqueue(func() { a.Application.QueueUpdateDraw(f) })
	return a
}

func (a *App) enqueue(send func()) {
	a.mu.Lock()
	a.pending = append(a.pending, send)
	a.mu.Unlock()

	select {
	case a.signal <- struct{}{}:
	default:
	}
}

func (a *App) forward() {
	for range a.signal {
		for {
			a.mu.Lock()
			if len(a.pending) == 0 {
				a.mu.Unlock()
				break
			}
			send := a.pending[0]
			a.pending = a.pending[1:]
			a.mu.Unlock()

			send()
		}
	}
}
