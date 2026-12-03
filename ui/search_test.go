package ui

import (
	"testing"
	"time"

	"github.com/gdamore/tcell/v2"
	"github.com/rivo/tview"
)

func newTestSearch(t *testing.T, target tview.Primitive) (*Search, *tview.Flex, tcell.SimulationScreen) {
	t.Helper()

	screen := tcell.NewSimulationScreen("UTF-8")
	if err := screen.Init(); err != nil {
		t.Fatal(err)
	}
	screen.SetSize(40, 10)

	app := NewApp()
	app.SetScreen(screen)

	pane := tview.NewFlex()
	pane.SetDirection(tview.FlexRow)
	pane.AddItem(target, 0, 1, true)
	app.SetRoot(pane, true)

	s := NewSearch(app)
	s.Open(target, pane)
	pane.SetRect(0, 0, 40, 10)
	pane.Draw(screen)

	return s, pane, screen
}

func TestSearchText(t *testing.T) {
	tv := tview.NewTextView()
	tv.SetWrap(false)
	tv.SetDynamicColors(true)
	tv.SetText("[red]alpha\nbeta\n\tgamma beta\n" + "x\nx\nx\nx\nx\nx\nx\nx\nx\nlast beta")

	s, pane, screen := newTestSearch(t, tv)
	if pane.GetItemCount() != 2 {
		t.Fatalf("expected the input to be added to the pane")
	}

	s.input.SetText("BETA")
	if !s.found || s.line != 1 || s.col != 0 {
		t.Fatalf("first match: got found=%v line=%d col=%d", s.found, s.line, s.col)
	}

	s.find(true)
	if s.line != 2 || s.col != 7 || s.start != 10 || s.end != 14 {
		t.Fatalf("second match: got line=%d col=%d start=%d end=%d", s.line, s.col, s.start, s.end)
	}

	// Typing more keeps the current match when it still matches.
	s.input.SetText("beta ")
	if s.found {
		t.Fatalf("expected no match for %q", "beta ")
	}
	s.input.SetText("beta")

	s.find(true)
	if s.line != 12 {
		t.Fatalf("third match: got line=%d", s.line)
	}
	pane.Draw(screen)
	s.highlight(screen)
	row, _ := tv.GetScrollOffset()
	_, y, _, _ := tv.GetInnerRect()
	x, _, _, _ := tv.GetInnerRect()
	str, style, _ := screen.Get(x+5, y+s.line-row)
	_, _, attrs := style.Decompose()
	if str != "b" || attrs&tcell.AttrReverse == 0 {
		t.Fatalf("expected highlighted 'b', got %q reverse=%v", str, attrs&tcell.AttrReverse != 0)
	}

	// Wraps around to the beginning.
	s.find(true)
	if s.line != 1 {
		t.Fatalf("wrapped match: got line=%d", s.line)
	}

	s.Close()
	if pane.GetItemCount() != 1 {
		t.Fatalf("expected the input to be removed from the pane")
	}
}

func TestSearchTree(t *testing.T) {
	root := tview.NewTreeNode(".")
	deployments := tview.NewTreeNode("Deployments")
	web := tview.NewTreeNode("web")
	webPod := tview.NewTreeNode("web-abc")
	api := tview.NewTreeNode("api")
	apiPod := tview.NewTreeNode("api-web-proxy")
	root.AddChild(deployments)
	deployments.AddChild(web).AddChild(api)
	web.AddChild(webPod)
	api.AddChild(apiPod)
	api.SetExpanded(false)

	tree := tview.NewTreeView()
	tree.SetRoot(root)
	tree.SetTopLevel(1)
	tree.SetCurrentNode(deployments)

	s, _, _ := newTestSearch(t, tree)

	s.input.SetText("web")
	if tree.GetCurrentNode() != web {
		t.Fatalf("first match: got %q", tree.GetCurrentNode().GetText())
	}
	s.find(true)
	if tree.GetCurrentNode() != webPod {
		t.Fatalf("second match: got %q", tree.GetCurrentNode().GetText())
	}
	s.find(true)
	if tree.GetCurrentNode() != apiPod || !api.IsExpanded() {
		t.Fatalf("third match: got %q, parent expanded=%v", tree.GetCurrentNode().GetText(), api.IsExpanded())
	}
	s.find(true)
	if tree.GetCurrentNode() != web {
		t.Fatalf("wrapped match: got %q", tree.GetCurrentNode().GetText())
	}
}

func TestSearchTable(t *testing.T) {
	table := tview.NewTable()
	for r, row := range [][]string{{"Type", "Message"}, {"Normal", "Pulled image"}, {"Warning", "Back-off pulling image"}} {
		for c, text := range row {
			table.SetCell(r, c, tview.NewTableCell(text))
		}
	}

	s, _, _ := newTestSearch(t, table)

	s.input.SetText("pull")
	if r, c := table.GetSelection(); r != 1 || c != 1 {
		t.Fatalf("first match: got %d,%d", r, c)
	}
	s.find(true)
	if r, c := table.GetSelection(); r != 2 || c != 1 {
		t.Fatalf("second match: got %d,%d", r, c)
	}

	s.Close()
	if rows, cols := table.GetSelectable(); rows || cols {
		t.Fatalf("expected table selection to be turned off")
	}
}

func TestSearchTabClosesAndSwitchesPane(t *testing.T) {
	screen := tcell.NewSimulationScreen("UTF-8")
	if err := screen.Init(); err != nil {
		t.Fatal(err)
	}
	screen.SetSize(40, 10)

	app := NewApp()
	app.SetScreen(screen)

	tree := tview.NewTreeView()
	tree.SetRoot(tview.NewTreeNode("."))
	text := tview.NewTextView()
	treePane := tview.NewFlex()
	treePane.SetDirection(tview.FlexRow)
	treePane.AddItem(tree, 0, 1, true)
	root := tview.NewFlex()
	root.AddItem(treePane, 0, 1, true)
	root.AddItem(text, 0, 1, false)
	app.SetRoot(root, true)

	s := NewSearch(app)

	// Mirrors the pane switching done by the pods presenter.
	app.SetInputCapture(func(event *tcell.EventKey) *tcell.EventKey {
		if _, ok := app.GetFocus().(*tview.TextArea); ok {
			return event
		}
		switch event.Key() {
		case tcell.KeyCtrlS:
			s.Open(tree, treePane)
			return nil
		case tcell.KeyTab:
			if app.GetFocus() == tree {
				app.SetFocus(text)
			} else {
				app.SetFocus(tree)
			}
			return nil
		}
		return event
	})

	done := make(chan struct{})
	go func() {
		defer close(done)
		if err := app.Run(); err != nil {
			t.Error(err)
		}
	}()

	screen.InjectKey(tcell.KeyCtrlS, 0, tcell.ModNone)
	screen.InjectKey(tcell.KeyTab, 0, tcell.ModNone)

	result := make(chan [2]bool, 1)
	for range 100 {
		app.Application.QueueUpdate(func() {
			result <- [2]bool{s.active, text.HasFocus()}
		})
		if r := <-result; !r[0] && r[1] {
			app.Stop()
			<-done
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	app.Stop()
	<-done
	t.Fatal("expected Tab to close the search and focus the other pane")
}
