package ui

import (
	"strings"

	"github.com/gdamore/tcell/v2"
	"github.com/rivo/tview"
	"github.com/rivo/uniseg"
)

// Search is an incremental, case-insensitive search over the contents of a
// TreeView, TextView or Table. It shows an input field at the bottom of the
// searched pane and moves to the first match as the query is typed. Calling
// Next (Ctrl+S while the input is focused) moves to the following match,
// wrapping around at the end.
type Search struct {
	app   *App
	input *tview.InputField

	active    bool
	target    tview.Primitive
	container *tview.Flex

	// Position of the current match in a TextView, as a line of the
	// stripped text and a byte offset in its lower-cased form. The screen
	// columns the match spans within that line are kept for highlighting.
	line, col  int
	start, end int
	found      bool
}

func NewSearch(app *App) *Search {
	s := &Search{app: app}

	s.input = tview.NewInputField()
	s.input.SetLabel("Search: ")
	s.input.SetChangedFunc(func(text string) {
		s.find(false)
	})
	s.input.SetDoneFunc(func(key tcell.Key) {
		s.Close()
	})
	s.input.SetInputCapture(func(event *tcell.EventKey) *tcell.EventKey {
		switch event.Key() {
		case tcell.KeyCtrlS:
			s.find(true)
			return nil
		case tcell.KeyUp, tcell.KeyDown, tcell.KeyPgUp, tcell.KeyPgDn,
			tcell.KeyTab, tcell.KeyBacktab:
			// Leave the search and let the pane handle the key, so that Tab
			// still switches panes.
			s.Close()
			s.app.QueueEvent(event)
			return nil
		}
		return event
	})

	app.SetAfterDrawFunc(s.highlight)

	return s
}

// Open starts a search on target, showing the input field at the bottom of
// container, which must be a row flex holding target. Must be called from the
// event loop.
func (s *Search) Open(target tview.Primitive, container *tview.Flex) {
	if s.active {
		s.Close()
	}

	s.active = true
	s.target = target
	s.container = container
	s.found = false
	s.input.SetText("")
	s.setMatched(true)

	switch t := target.(type) {
	case *tview.TextView:
		s.line, _ = t.GetScrollOffset()
		s.col = 0
	case *tview.Table:
		row, _ := t.GetOffset()
		t.SetSelectable(true, true)
		t.Select(row, 0)
	}

	container.AddItem(s.input, 1, 0, false)
	s.app.SetFocus(s.input)
}

// Close hides the search input and returns focus to the searched pane. Must
// be called from the event loop.
func (s *Search) Close() {
	if !s.active {
		return
	}
	s.active = false

	if t, ok := s.target.(*tview.Table); ok {
		t.SetSelectable(false, false)
	}

	s.container.RemoveItem(s.input)
	if s.input.HasFocus() {
		s.app.SetFocus(s.target)
	}
	s.target, s.container = nil, nil
}

// IsTarget reports whether a search is open on p.
func (s *Search) IsTarget(p tview.Primitive) bool {
	return s.active && s.target == p
}

func (s *Search) find(next bool) {
	query := strings.ToLower(s.input.GetText())
	if query == "" {
		s.found = false
		s.setMatched(true)
		return
	}

	var found bool
	switch t := s.target.(type) {
	case *tview.TreeView:
		found = findInTree(t, query, next)
	case *tview.Table:
		found = findInTable(t, query, next)
	case *tview.TextView:
		found = s.findInText(t, query, next)
	}
	s.setMatched(found)
}

func (s *Search) setMatched(matched bool) {
	if matched {
		s.input.SetFieldTextColor(tview.Styles.PrimaryTextColor)
	} else {
		s.input.SetFieldTextColor(tcell.ColorRed)
	}
}

func findInTree(t *tview.TreeView, query string, next bool) bool {
	var nodes []*tview.TreeNode
	root := t.GetRoot()
	if root == nil {
		return false
	}
	root.Walk(func(node, parent *tview.TreeNode) bool {
		if node != root {
			nodes = append(nodes, node)
		}
		return true
	})

	start := 0
	current := t.GetCurrentNode()
	for i, node := range nodes {
		if node == current {
			start = i
			break
		}
	}
	if next {
		start++
	}

	for i := range nodes {
		node := nodes[(start+i)%len(nodes)]
		if !strings.Contains(strings.ToLower(node.GetText()), query) {
			continue
		}
		path := t.GetPath(node)
		for _, n := range path[:len(path)-1] {
			n.SetExpanded(true)
		}
		t.SetCurrentNode(node)
		return true
	}

	return false
}

func findInTable(t *tview.Table, query string, next bool) bool {
	rows, cols := t.GetRowCount(), t.GetColumnCount()
	if rows == 0 || cols == 0 {
		return false
	}

	row, col := t.GetSelection()
	start := row*cols + col
	if next {
		start++
	}

	total := rows * cols
	for i := range total {
		idx := (start + i) % total
		r, c := idx/cols, idx%cols
		cell := t.GetCell(r, c)
		if cell == nil || !strings.Contains(strings.ToLower(cell.Text), query) {
			continue
		}
		t.Select(r, c)
		return true
	}

	return false
}

func (s *Search) findInText(t *tview.TextView, query string, next bool) bool {
	lines := strings.Split(strings.ToLower(t.GetText(true)), "\n")
	if s.line < 0 || s.line >= len(lines) {
		s.line, s.col = 0, 0
	}

	col := s.col
	if next && s.found {
		col++
	}

	// Visit the starting line twice: once from col, and once more from its
	// beginning after wrapping around.
	for i := 0; i <= len(lines); i++ {
		lineIdx := (s.line + i) % len(lines)
		line := lines[lineIdx]
		from := 0
		if i == 0 {
			from = min(col, len(line))
		}
		idx := strings.Index(line[from:], query)
		if idx < 0 {
			continue
		}

		s.line, s.col, s.found = lineIdx, from+idx, true
		s.start = textWidth(line[:s.col])
		s.end = textWidth(line[:s.col+len(query)])
		s.scrollToMatch(t)
		return true
	}

	s.found = false
	return false
}

func (s *Search) scrollToMatch(t *tview.TextView) {
	_, _, width, height := t.GetInnerRect()
	row, col := t.GetScrollOffset()

	if s.line < row || s.line >= row+height {
		row = max(0, s.line-height/3)
	}

	if s.start < col || s.end > col+width {
		col = max(0, s.start-width/2)
	}

	t.ScrollTo(row, col)
}

// highlight marks the current TextView match on screen, since text views have
// no selection of their own.
func (s *Search) highlight(screen tcell.Screen) {
	if !s.active || !s.found {
		return
	}
	t, ok := s.target.(*tview.TextView)
	if !ok {
		return
	}

	x, y, width, height := t.GetInnerRect()
	row, col := t.GetScrollOffset()
	if s.line < row || s.line >= row+height {
		return
	}
	y += s.line - row

	for cx := max(s.start-col, 0); cx < min(s.end-col, width); cx++ {
		str, style, _ := screen.Get(x+cx, y)
		screen.Put(x+cx, y, str, style.Reverse(true))
	}
}

// textWidth returns the screen width of text as drawn by a TextView, with tabs
// advancing to the next tab stop.
func textWidth(text string) int {
	width := 0
	for _, r := range text {
		if r == '\t' {
			width += tview.TabSize - width%tview.TabSize
			continue
		}
		width += uniseg.StringWidth(string(r))
	}
	return width
}
