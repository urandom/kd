package ui

import (
	"github.com/rivo/tview"
	"github.com/urandom/kd/ui/event"
)

type UI struct {
	App               *App
	Pages             *tview.Pages
	NamespaceDropDown *tview.DropDown
	Picker            ModalList
	PodsTree          *tview.TreeView
	PodsTreePane      *tview.Flex
	PodsDetails       *tview.Flex
	PodData           *tview.TextView
	PodEvents         *tview.Table
	StatusBar         StatusBar
	ActionBar         *ActionBar
	Search            *Search

	InputEvents *event.Input
}

func New() *UI {
	app := NewApp()
	pages := tview.NewPages()

	ui := UI{App: app, Pages: pages, InputEvents: event.NewInput()}

	ui.init()

	return &ui
}

func (ui *UI) init() {
	ui.App.SetInputCapture(ui.InputEvents.GetInputCapture())
	ui.App.EnableMouse(true)
	ui.App.SetRoot(ui.Pages, true)

	ui.setupPages()
}
