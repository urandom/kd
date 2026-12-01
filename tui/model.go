// Package tui is kd's terminal interface, built with Bubble Tea. It keeps the
// two-panel, F-key driven layout of Midnight Commander: a tree of controllers
// and pods on the left, details of the selected object on the right, and an
// action bar along the bottom.
package tui

import (
	"context"
	"log"
	"strings"

	"charm.land/bubbles/v2/spinner"
	"charm.land/bubbles/v2/table"
	"charm.land/bubbles/v2/tree"
	"charm.land/bubbles/v2/viewport"
	tea "charm.land/bubbletea/v2"
	"charm.land/huh/v2"
	"charm.land/lipgloss/v2"
	"github.com/charmbracelet/x/ansi"
	"github.com/urandom/kd/ext"
	"github.com/urandom/kd/k8s"
	"github.com/urandom/kd/markup"
	av1 "k8s.io/api/apps/v1"
)

const allNamespaces = " ALL "

type focusArea int

const (
	focusTree focusArea = iota
	focusDetails
)

type detailsMode int

const (
	modeObject detailsMode = iota
	modeEvents
	modeLog
	modeText
)

var modeTitles = map[detailsMode]string{
	modeObject: "Details",
	modeEvents: "Events",
	modeLog:    "Logs",
	modeText:   "Text",
}

type Model struct {
	bridge        *bridge
	clientFactory func() (*k8s.Client, error)
	extManager    ext.Manager
	client        *k8s.Client

	width, height int

	namespaces []string
	namespace  string // "" shows all namespaces
	watching   <-chan k8s.PodWatcherEvent
	stopWatch  context.CancelFunc

	tree       tree.Model
	treeLoaded bool
	closed     map[string]bool
	selected   string // key of the selected tree node

	object     k8s.ObjectMetaGetter
	focus      focusArea
	mode       detailsMode
	fullscreen bool
	// gen increases whenever the details pane changes what it shows, so
	// results for anything shown before can be told apart and dropped.
	gen int

	viewport viewport.Model
	table    table.Model
	logText  *strings.Builder
	stopLog  context.CancelFunc

	more ext.ObjectSelectedDataSlice

	spinner spinner.Model
	busy    []string
	flash   string

	dialogs []*dialog
}

// Run starts the interface and blocks until the user quits.
func Run(manager ext.Manager, clientFactory func() (*k8s.Client, error)) error {
	m := newModel(manager, clientFactory)
	p := tea.NewProgram(m)
	m.bridge.program = p
	_, err := p.Run()
	return err
}

func newModel(manager ext.Manager, clientFactory func() (*k8s.Client, error)) Model {
	t := table.New()
	t.Focus()
	return Model{
		bridge:        newBridge(),
		clientFactory: clientFactory,
		extManager:    manager,
		tree:          newTree(),
		closed:        map[string]bool{},
		viewport:      viewport.New(),
		table:         t,
		spinner:       spinner.New(spinner.WithSpinner(spinner.Dot), spinner.WithStyle(styleStatus)),
		busy:          []string{"Connecting"},
	}
}

func (m Model) Init() tea.Cmd {
	return tea.Batch(m.spinner.Tick, loadClient(m.clientFactory))
}

func (m Model) Update(msg tea.Msg) (tea.Model, tea.Cmd) {
	switch msg := msg.(type) {
	case tea.WindowSizeMsg:
		m.width, m.height = msg.Width, msg.Height
		m.resize()
		if d := m.dialog(); d != nil {
			_, cmd := d.form.Update(msg)
			return m, cmd
		}
		return m, nil

	case tea.KeyPressMsg:
		return m.handleKey(msg)

	case tea.MouseClickMsg:
		return m.handleClick(msg.Mouse())

	case tea.MouseWheelMsg:
		return m.handleWheel(msg.Mouse())

	case spinner.TickMsg:
		if len(m.busy) == 0 {
			return m, nil
		}
		var cmd tea.Cmd
		m.spinner, cmd = m.spinner.Update(msg)
		return m, cmd

	case clientMsg:
		m.stopBusy("Connecting")
		if msg.err != nil {
			log.Println("Error creating k8s client:", msg.err)
			return m.showDialog(errorDialog(msg.err, nil, true))
		}
		m.client = msg.client
		if err := m.extManager.Start(m.bridge.options(m.client)...); err != nil {
			log.Println("Error starting extension manager:", err)
		}
		return m.loadNamespaces()

	case namespacesMsg:
		m.stopBusy("Loading namespaces")
		if msg.err != nil {
			log.Println("Error getting cluster namespaces:", msg.err)
			return m.showDialog(errorDialog(msg.err, Model.loadNamespaces, false))
		}
		m.namespaces = msg.namespaces
		if len(m.namespaces) > 0 && m.namespaces[0] == "" {
			m.namespaces[0] = allNamespaces
		}
		// Start with the first real namespace rather than all of them.
		initial := allNamespaces
		if len(m.namespaces) > 1 {
			initial = m.namespaces[1]
		}
		return m.switchNamespace(initial)

	case watchMsg:
		m.stopBusy("Loading pods")
		if msg.err != nil {
			log.Printf("Error getting pod tree for namespace %q: %s", msg.ns, msg.err)
			ns := displayNamespace(msg.ns)
			return m.showDialog(errorDialog(msg.err, func(m Model) (Model, tea.Cmd) {
				return m.switchNamespace(ns)
			}, false))
		}
		if msg.ns != m.namespace {
			msg.cancel()
			return m, nil
		}
		m.watching, m.stopWatch = msg.events, msg.cancel
		return m, nextTree(msg.ns, msg.events)

	case treeMsg:
		if msg.events != m.watching || msg.closed {
			return m, nil
		}
		log.Printf("Updating tree view with pods for namespace %q", msg.ns)
		cmd := m.applyTree(msg.tree)
		return m, tea.Batch(cmd, nextTree(msg.ns, msg.events))

	case detailsMsg:
		if msg.gen == m.gen && m.mode == modeObject {
			m.viewport.SetContent(msg.text)
			m.viewport.GotoTop()
		}
		return m, nil

	case eventsMsg:
		if msg.gen != m.gen {
			return m, nil
		}
		m.stopBusy("Loading events")
		if msg.err != nil {
			return m.showDialog(errorDialog(msg.err, Model.refreshDetails, false))
		}
		m.setEvents(msg.rows)
		return m, nil

	case logStartMsg:
		if msg.gen != m.gen {
			if msg.cancel != nil {
				msg.cancel()
			}
			return m, nil
		}
		m.stopBusy("Loading logs")
		switch {
		case msg.err != nil:
			return m.showDialog(errorDialog(msg.err, Model.refreshDetails, false))
		case msg.containers != nil:
			object, gen := m.object, m.gen
			return m.showDialog(pickDialog("Containers", msg.containers, "", func(m Model, container string) (Model, tea.Cmd) {
				if m.gen != gen {
					return m, nil
				}
				return m, tea.Batch(m.startBusy("Loading logs"), startLogs(gen, m.client, object, container))
			}))
		case msg.data == nil:
			return m.flashText("No containers with logs")
		}
		m.stopLog = msg.cancel
		return m, nextLog(msg.gen, msg.data)

	case logMsg:
		if msg.gen != m.gen || msg.closed {
			return m, nil
		}
		follow := m.viewport.AtBottom()
		m.logText.WriteString(markup.Render(string(msg.chunk)))
		m.viewport.SetContent(m.logText.String())
		if follow {
			m.viewport.GotoBottom()
		}
		return m, nextLog(msg.gen, msg.data)

	case moreMsg:
		if msg.gen != m.gen {
			return m, nil
		}
		if msg.err != nil {
			return m.showDialog(errorDialog(msg.err, nil, false))
		}
		m.more = msg.data
		return m, nil

	case doneMsg:
		m.stopBusy(msg.label)
		if msg.err == nil {
			return m, nil
		}
		var retry func(Model) (Model, tea.Cmd)
		if msg.fn != nil {
			retry = func(m Model) (Model, tea.Cmd) { return m.runTask(msg.label, msg.fn) }
		}
		return m.showDialog(errorDialog(msg.err, retry, false))

	case editedMsg:
		cmd := applyEdit(m.client, msg)
		if cmd == nil {
			return m, nil
		}
		return m, tea.Batch(m.startBusy(labelUpdating), cmd)

	case updateFailedMsg:
		m.stopBusy(labelUpdating)
		return m, editObject(msg.object, msg.edited, msg.message)

	case clearFlashMsg:
		if m.flash == msg.text {
			m.flash = ""
		}
		return m, nil

	case pickMsg:
		d := pickDialog(msg.title, msg.choices, "", func(m Model, choice string) (Model, tea.Cmd) {
			msg.reply <- choice
			return m, nil
		})
		d.onCancel = func(m Model) (Model, tea.Cmd) {
			msg.reply <- ""
			return m, nil
		}
		return m.showDialog(d)

	case showTextMsg:
		m.resetDetails()
		m.mode = modeText
		m.viewport.SetContent(markup.Render(msg.text))
		m.viewport.GotoTop()
		return m.setFocus(focusDetails), nil

	case showObjectMsg:
		return m, m.showObject(msg.object)
	}

	// Anything else may belong to the open dialog's form, such as cursor
	// blinks.
	if d := m.dialog(); d != nil {
		return m.updateDialog(msg)
	}
	return m, nil
}

func (m Model) View() tea.View {
	v := tea.NewView("")
	v.AltScreen = true
	v.MouseMode = tea.MouseModeCellMotion
	v.WindowTitle = "kd"
	if m.width == 0 || m.height == 0 {
		return v
	}

	treeWidth, paneHeight := m.layout()
	top := fit(" Namespace [Ctrl-N]: "+displayNamespace(m.namespace), m.width)

	details := m.detailsView()
	var panes string
	if m.fullscreen {
		panes = box(details, m.width, paneHeight, modeTitles[m.mode], m.focus == focusDetails)
	} else {
		treeContent := ""
		if m.treeLoaded {
			treeContent = m.tree.View()
		}
		panes = lipgloss.JoinHorizontal(lipgloss.Top,
			box(treeContent, treeWidth, paneHeight, "Pods", m.focus == focusTree),
			box(details, m.width-treeWidth, paneHeight, modeTitles[m.mode], m.focus == focusDetails),
		)
	}

	status := m.flash
	if len(m.busy) > 0 {
		status = m.spinner.View() + " " + m.busy[len(m.busy)-1]
	}
	bar, _ := renderActionBar(m.actions(), m.width)

	content := lipgloss.JoinVertical(lipgloss.Left, top, panes, fit(" "+styleStatus.Render(status), m.width), bar)
	if d := m.dialog(); d != nil {
		content = overlay(content, d, m.width, m.height)
	}
	v.SetContent(content)
	return v
}

func (m Model) detailsView() string {
	switch {
	case m.mode == modeEvents:
		return m.table.View()
	case m.object == nil && m.mode != modeText:
		return lipgloss.NewStyle().Foreground(lipgloss.Color("#90ee90")).Render("<- Select an object")
	}
	return m.viewport.View()
}

// layout returns the width of the tree pane and the height of both panes.
func (m Model) layout() (treeWidth, paneHeight int) {
	return m.width / 2, max(m.height-3, 2)
}

func (m *Model) resize() {
	treeWidth, paneHeight := m.layout()
	detailsWidth := m.width - treeWidth
	if m.fullscreen {
		detailsWidth = m.width
	}
	m.tree.SetSize(max(treeWidth-2, 0), max(paneHeight-2, 0))
	m.viewport.SetWidth(max(detailsWidth-2, 0))
	m.viewport.SetHeight(max(paneHeight-2, 0))
	m.table.SetWidth(max(detailsWidth-2, 0))
	m.table.SetHeight(max(paneHeight-2, 0))
	m.setEventColumns()
}

func (m Model) setFocus(f focusArea) Model {
	m.focus = f
	setTreeFocus(&m.tree, f == focusTree)
	styles := table.DefaultStyles()
	styles.Header = styleHeader.Padding(0, 1)
	if f == focusDetails {
		styles.Selected = styleSelected
	} else {
		styles.Selected = lipgloss.NewStyle()
	}
	m.table.SetStyles(styles)
	if f == focusTree {
		m.fullscreen = false
		m.resize()
	}
	return m
}

func (m Model) handleKey(msg tea.KeyPressMsg) (tea.Model, tea.Cmd) {
	if m.dialog() != nil {
		return m.updateDialog(msg)
	}

	switch msg.String() {
	case "ctrl+c":
		return m, tea.Quit
	case "f1", "f2", "f3", "f4", "f5", "f6", "f7", "f8", "f9", "f10":
		n := int(msg.String()[1] - '0')
		if len(msg.String()) == 3 {
			n = 10
		}
		return m.runAction(n)
	case "tab", "shift+tab":
		if m.focus == focusTree {
			return m.setFocus(focusDetails), nil
		}
		return m.setFocus(focusTree), nil
	case "ctrl+n":
		return m.chooseNamespace()
	case "ctrl+f":
		if m.focus == focusDetails {
			m.fullscreen = !m.fullscreen
			m.resize()
		}
		return m, nil
	case "esc":
		if m.mode == modeText && m.object != nil {
			m.mode = modeObject
			return m, m.showObject(m.object)
		}
		return m, nil
	}

	var cmd tea.Cmd
	switch {
	case m.focus == focusTree:
		m.tree, cmd = m.tree.Update(msg)
		recordClosed(&m.tree, m.closed)
		return m, tea.Batch(cmd, m.syncSelection())
	case m.mode == modeEvents:
		m.table, cmd = m.table.Update(msg)
	default:
		m.viewport, cmd = m.viewport.Update(msg)
	}
	return m, cmd
}

func (m Model) handleClick(mouse tea.Mouse) (tea.Model, tea.Cmd) {
	if m.dialog() != nil || mouse.Button != tea.MouseLeft {
		return m, nil
	}
	treeWidth, paneHeight := m.layout()
	switch {
	case mouse.Y == 0:
		return m.chooseNamespace()
	case mouse.Y == m.height-1:
		_, spans := renderActionBar(m.actions(), m.width)
		for _, s := range spans {
			if mouse.X >= s.start && mouse.X < s.end {
				return m.runAction(s.number)
			}
		}
		return m, nil
	case mouse.Y > paneHeight:
		return m, nil
	case m.fullscreen || mouse.X >= treeWidth:
		return m.setFocus(focusDetails), nil
	}

	m = m.setFocus(focusTree)
	// The first tree line is below the top bar and the pane's border.
	row := mouse.Y - 2 + m.tree.ViewportYOffset()
	if mouse.Y < 2 || mouse.Y >= paneHeight || row >= m.tree.Root().Size() {
		return m, nil
	}
	node := m.tree.Node(row)
	if node == nil {
		return m, nil
	}
	if node.IsSelected() && len(node.ChildNodes()) > 0 {
		// Clicking the selected parent expands or collapses it.
		m.tree.ToggleCurrentNode()
		recordClosed(&m.tree, m.closed)
		return m, nil
	}
	m.tree.SetYOffset(node.YOffset())
	return m, m.syncSelection()
}

func (m Model) handleWheel(mouse tea.Mouse) (tea.Model, tea.Cmd) {
	if m.dialog() != nil {
		return m, nil
	}
	treeWidth, _ := m.layout()
	up := mouse.Button == tea.MouseWheelUp
	if !m.fullscreen && mouse.X < treeWidth {
		if up {
			m.tree.Up()
		} else {
			m.tree.Down()
		}
		return m, m.syncSelection()
	}
	switch {
	case m.mode == modeEvents && up:
		m.table.MoveUp(1)
	case m.mode == modeEvents:
		m.table.MoveDown(1)
	case up:
		m.viewport.ScrollUp(3)
	default:
		m.viewport.ScrollDown(3)
	}
	return m, nil
}

// actions lists the F-key actions available for the current state.
func (m Model) actions() []action {
	var actions []action
	ctrl, isCtrl := m.object.(k8s.Controller)
	if m.object != nil {
		actions = append(actions, action{1, "Details"}, action{2, "Events"})
		if !isCtrl || len(ctrl.Pods()) > 0 {
			actions = append(actions, action{3, "Logs"})
		}
		switch m.mode {
		case modeObject:
			actions = append(actions, action{4, "Edit"})
		case modeLog, modeText:
			actions = append(actions, action{4, "View"})
		}
	}
	if m.focus == focusTree || m.object != nil {
		actions = append(actions, action{5, "Refresh"})
	}
	if m.object != nil && !isCtrl {
		actions = append(actions, action{6, "Delete"})
	}
	if isCtrl && ctrl.Category() == k8s.CategoryDeployment {
		actions = append(actions, action{7, "Scale"})
	}
	if m.object != nil && len(m.more) > 0 {
		actions = append(actions, action{9, "More"})
	}
	return append(actions, action{10, "Quit"})
}

func (m Model) runAction(n int) (tea.Model, tea.Cmd) {
	available := false
	for _, a := range m.actions() {
		available = available || a.number == n
	}
	if !available {
		return m, nil
	}

	switch n {
	case 1, 2, 3:
		m.mode = map[int]detailsMode{1: modeObject, 2: modeEvents, 3: modeLog}[n]
		return m, m.showObject(m.object)
	case 4:
		if m.mode == modeObject {
			return m, editObject(m.object, nil, "")
		}
		return m, viewText(ansi.Strip(m.viewport.GetContent()))
	case 5:
		if m.focus == focusTree {
			return m.switchNamespace(displayNamespace(m.namespace))
		}
		return m.refreshDetails()
	case 6:
		object := m.object
		name := object.GetObjectMeta().GetName()
		return m.showDialog(confirmDialog("Warning", "Are you sure you want to delete "+name+"?",
			func(m Model) (Model, tea.Cmd) {
				return m.runTask("Deleting "+name, deleteObject(m.client, object))
			}))
	case 7:
		ctrl := m.object.(k8s.Controller)
		replicas := 0
		if d, ok := ctrl.Controller().(*av1.Deployment); ok && d.Spec.Replicas != nil {
			replicas = int(*d.Spec.Replicas)
		}
		return m.showDialog(numberDialog("Scale deployment", "Replicas", replicas, func(m Model, n int) (Model, tea.Cmd) {
			if n == replicas {
				return m, nil
			}
			return m.runTask("Scaling "+ctrl.GetObjectMeta().GetName(), scaleDeployment(m.client, ctrl, n))
		}))
	case 9:
		more := m.more
		return m.showDialog(pickDialog("More", more.Labels(), "", func(m Model, choice string) (Model, tea.Cmd) {
			if selected := more.FindForLabel(choice); selected.Valid() {
				return m.runTask("", selected.Callback)
			}
			return m, nil
		}))
	case 10:
		return m, tea.Quit
	}
	return m, nil
}

func (m Model) chooseNamespace() (tea.Model, tea.Cmd) {
	if len(m.namespaces) == 0 {
		return m, nil
	}
	return m.showDialog(pickDialog("Namespace", m.namespaces, displayNamespace(m.namespace), Model.switchNamespace))
}

func (m Model) loadNamespaces() (Model, tea.Cmd) {
	return m, tea.Batch(m.startBusy("Loading namespaces"), loadNamespaces(m.client))
}

// switchNamespace starts watching the pod tree of ns, which may be
// allNamespaces.
func (m Model) switchNamespace(ns string) (Model, tea.Cmd) {
	if ns == allNamespaces {
		ns = ""
	}
	if m.stopWatch != nil {
		m.stopWatch()
		m.stopWatch = nil
	}
	m.watching = nil
	if ns != m.namespace {
		// Start the new namespace's tree on its first category.
		m.treeLoaded = false
		m.selected = ""
	}
	m.namespace = ns
	m = m.setFocus(focusTree)
	return m, tea.Batch(m.startBusy("Loading pods"), watchPods(m.client, ns))
}

func (m *Model) applyTree(podTree k8s.PodTree) tea.Cmd {
	m.tree.SetNodes(buildTree(displayNamespace(m.namespace), podTree, m.closed))
	if !selectKey(&m.tree, m.selected) && !m.treeLoaded {
		// Start on the first category rather than the root.
		m.tree.SetYOffset(1)
	}
	m.treeLoaded = true

	// The selected node may hold a newer copy of the shown object.
	if ref, ok := refOf(m.tree.NodeAtCurrentOffset()); ok && ref.key == m.selected && ref.object != nil {
		m.object = ref.object
	}
	return m.syncSelection()
}

// syncSelection shows the object of the selected tree node if the selection
// changed. Category nodes have no object and leave the details alone.
func (m *Model) syncSelection() tea.Cmd {
	ref, ok := refOf(m.tree.NodeAtCurrentOffset())
	if !ok || ref.key == m.selected {
		return nil
	}
	m.selected = ref.key
	if ref.object == nil {
		return nil
	}
	return m.showObject(ref.object)
}

// resetDetails stops whatever the details pane was showing.
func (m *Model) resetDetails() {
	if m.stopLog != nil {
		m.stopLog()
		m.stopLog = nil
	}
	m.stopBusy("Loading events")
	m.stopBusy("Loading logs")
	m.gen++
	m.more = nil
}

func (m *Model) showObject(object k8s.ObjectMetaGetter) tea.Cmd {
	m.resetDetails()
	m.object = object
	if m.mode == modeText {
		m.mode = modeObject
	}
	cmds := []tea.Cmd{loadMoreActions(m.gen, object, m.bridge)}
	switch m.mode {
	case modeObject:
		cmds = append(cmds, loadDetails(m.gen, object, m.bridge))
	case modeEvents:
		m.setEvents(nil)
		cmds = append(cmds, m.startBusy("Loading events"), loadEvents(m.gen, m.client, object))
	case modeLog:
		m.logText = &strings.Builder{}
		m.viewport.SetContent("")
		cmds = append(cmds, m.startBusy("Loading logs"), startLogs(m.gen, m.client, object, ""))
	}
	return tea.Batch(cmds...)
}

func (m Model) refreshDetails() (Model, tea.Cmd) {
	if m.object == nil {
		return m, nil
	}
	return m, m.showObject(m.object)
}

var eventHeaders = []string{"Type", "Reason", "Age", "From", "Message"}

func (m *Model) setEvents(rows [][]string) {
	tableRows := make([]table.Row, len(rows))
	for i, r := range rows {
		tableRows[i] = r
	}
	m.table.SetRows(tableRows)
	m.table.GotoTop()
	m.setEventColumns()
}

// setEventColumns sizes the event columns to their content, giving the
// message whatever is left.
func (m *Model) setEventColumns() {
	rows := m.table.Rows()
	if len(rows) == 0 {
		m.table.SetColumns([]table.Column{{Title: "No events", Width: max(m.table.Width()-2, 10)}})
		return
	}
	columns := make([]table.Column, len(eventHeaders))
	used := 0
	for i, h := range eventHeaders {
		width := lipgloss.Width(h)
		for _, r := range rows {
			width = max(width, lipgloss.Width(r[i]))
		}
		if i < len(eventHeaders)-1 {
			width = min(width, 30)
			used += width + 2
		}
		columns[i] = table.Column{Title: h, Width: width}
	}
	columns[len(columns)-1].Width = max(m.table.Width()-used-2, 10)
	m.table.SetColumns(columns)
}

const labelUpdating = "Updating"

// runTask runs fn in the background, showing label in the status bar.
func (m Model) runTask(label string, fn func() error) (Model, tea.Cmd) {
	cmd := func() tea.Msg {
		return doneMsg{label: label, err: fn(), fn: fn}
	}
	if label == "" {
		return m, cmd
	}
	return m, tea.Batch(m.startBusy(label), cmd)
}

// startBusy shows label with a spinner in the status bar until a matching
// stopBusy.
func (m *Model) startBusy(label string) tea.Cmd {
	m.busy = append(m.busy, label)
	if len(m.busy) == 1 {
		return m.spinner.Tick
	}
	return nil
}

func (m *Model) stopBusy(label string) {
	for i := len(m.busy) - 1; i >= 0; i-- {
		if m.busy[i] == label {
			m.busy = append(m.busy[:i], m.busy[i+1:]...)
			return
		}
	}
}

func (m Model) flashText(text string) (Model, tea.Cmd) {
	m.flash = text
	return m, flashCmd(text)
}

func (m Model) dialog() *dialog {
	if len(m.dialogs) == 0 {
		return nil
	}
	return m.dialogs[0]
}

// showDialog opens d, or queues it behind the dialog already open.
func (m Model) showDialog(d *dialog) (Model, tea.Cmd) {
	m.dialogs = append(m.dialogs, d)
	if len(m.dialogs) > 1 {
		return m, nil
	}
	return m, m.openDialog(d)
}

// openDialog starts d's form. Forms lay out their fields from the window
// size, so they need it before they first render.
func (m Model) openDialog(d *dialog) tea.Cmd {
	init := d.form.Init()
	_, sized := d.form.Update(tea.WindowSizeMsg{Width: m.width, Height: m.height})
	return tea.Batch(init, sized)
}

func (m Model) updateDialog(msg tea.Msg) (tea.Model, tea.Cmd) {
	d := m.dialog()
	_, cmd := d.form.Update(msg)

	var next func(Model) (Model, tea.Cmd)
	switch d.form.State {
	case huh.StateCompleted:
		if d.onDone != nil {
			next = func(m Model) (Model, tea.Cmd) { return d.onDone(m, d) }
		}
	case huh.StateAborted:
		next = d.onCancel
	default:
		return m, cmd
	}

	// The form has finished: close it, open the next queued dialog, and
	// act on the result.
	m.dialogs = m.dialogs[1:]
	var cmds []tea.Cmd
	if queued := m.dialog(); queued != nil {
		cmds = append(cmds, m.openDialog(queued))
	}
	if next != nil {
		var nextCmd tea.Cmd
		m, nextCmd = next(m)
		cmds = append(cmds, nextCmd)
	}
	return m, tea.Batch(cmds...)
}

func displayNamespace(ns string) string {
	if ns == "" {
		return allNamespaces
	}
	return ns
}
