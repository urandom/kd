package ui

import (
	"github.com/rivo/tview"
)

const (
	PageModal = "modal"
	PagePods  = "pods"
)

func (ui *UI) setupPages() {
	ui.NamespaceDropDown = tview.NewDropDown()
	ui.NamespaceDropDown.SetLabel("Namespace [CTRL-N[]: ")

	ui.PodsTree = tview.NewTreeView()
	ui.PodsTree.SetTopLevel(1)
	ui.PodsTree.SetRoot(tview.NewTreeNode("."))
	ui.PodsTree.SetBorder(true)
	ui.PodsTree.SetTitle("Pods")

	// The panes are row flexes so that the search input can be shown at the
	// bottom of either.
	ui.PodsTreePane = tview.NewFlex()
	ui.PodsTreePane.SetDirection(tview.FlexRow)
	ui.PodsTreePane.AddItem(ui.PodsTree, 0, 1, false)

	ui.PodsDetails = tview.NewFlex()
	ui.PodsDetails.SetDirection(tview.FlexRow)
	ui.PodData = tview.NewTextView()
	ui.PodData.SetWrap(false)
	ui.PodData.SetDynamicColors(true)
	ui.PodData.SetText("[lightgreen]<- Select an object")
	ui.PodData.SetBorder(true)
	ui.PodData.SetTitle("Details")
	ui.PodsDetails.AddItem(ui.PodData, 0, 1, false)

	ui.PodEvents = tview.NewTable()
	ui.PodEvents.SetBorders(true)
	ui.PodEvents.SetBorder(true)
	ui.PodEvents.SetTitle("Events")

	ui.StatusBar = NewStatusBar(ui.App)
	ui.ActionBar = NewActionBar(ui.InputEvents)
	ui.Search = NewSearch(ui.App)

	contentFlex := tview.NewFlex()
	contentFlex.AddItem(ui.PodsTreePane, 0, 1, false)
	contentFlex.AddItem(ui.PodsDetails, 0, 1, false)

	flex := tview.NewFlex()
	flex.SetDirection(tview.FlexRow)
	flex.AddItem(ui.NamespaceDropDown, 1, 0, false)
	flex.AddItem(contentFlex, 0, 1, true)
	flex.AddItem(ui.StatusBar, 1, 0, false)
	flex.AddItem(ui.ActionBar, 1, 0, false)
	ui.Pages.AddPage(PagePods, flex, true, false)
}
