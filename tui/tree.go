package tui

import (
	"charm.land/bubbles/v2/key"
	"charm.land/bubbles/v2/tree"
	"charm.land/lipgloss/v2"
	"github.com/urandom/kd/k8s"
	cv1 "k8s.io/api/core/v1"
)

// nodeRef is the value stored in each tree node. key identifies the node
// across rebuilds of the tree, which happen on every watch update.
type nodeRef struct {
	key      string
	label    string
	object   k8s.ObjectMetaGetter
	category bool
}

func (r nodeRef) String() string { return r.label }

func refOf(n *tree.Node) (nodeRef, bool) {
	if n == nil {
		return nodeRef{}, false
	}
	ref, ok := n.GivenValue().(nodeRef)
	return ref, ok
}

func newTree() tree.Model {
	t := tree.New(nil, 0, 0)
	t.SetShowHelp(false)
	t.SetCursorCharacter("")
	t.SetScrollOff(2)
	t.KeyMap.Down = key.NewBinding(key.WithKeys("down", "j"))
	t.KeyMap.Up = key.NewBinding(key.WithKeys("up", "k"))
	t.KeyMap.PageDown = key.NewBinding(key.WithKeys("pgdown"))
	t.KeyMap.PageUp = key.NewBinding(key.WithKeys("pgup"))
	t.KeyMap.HalfPageDown = key.NewBinding()
	t.KeyMap.HalfPageUp = key.NewBinding()
	t.KeyMap.ShowFullHelp = key.NewBinding()
	t.KeyMap.CloseFullHelp = key.NewBinding()
	setTreeFocus(&t, true)
	return t
}

// setTreeFocus styles the selected node as a highlighted bar, cyan when the
// tree has focus and grey when it doesn't.
func setTreeFocus(t *tree.Model, focused bool) {
	selected := styleSelectedBlur
	if focused {
		selected = styleSelected
	}
	styles := tree.DefaultDarkStyles()
	styles.NodeStyleFunc = func(children tree.Nodes, i int) lipgloss.Style {
		if ref, ok := refOf(children.At(i)); ok && ref.category {
			return lipgloss.NewStyle().Foreground(colorCategory)
		}
		return lipgloss.NewStyle()
	}
	styles.ParentNodeStyleFunc = styles.NodeStyleFunc
	styles.RootNodeStyle = styleTitle
	styles.SelectedNodeStyleFunc = func(tree.Nodes, int) lipgloss.Style { return selected }
	styles.EnumeratorStyle = lipgloss.NewStyle().Foreground(lipgloss.Color("8"))
	styles.IndenterStyle = styles.EnumeratorStyle
	styles.SelectedEnumeratorStyle = styles.EnumeratorStyle
	t.SetStyles(styles)
}

// buildTree turns a pod tree into tree nodes, grouping controllers by
// category: category → controller → pods. Nodes whose key is in closed start
// collapsed.
func buildTree(rootLabel string, podTree k8s.PodTree, closed map[string]bool) *tree.Node {
	root := tree.Root(nodeRef{key: "root", label: rootLabel})

	var (
		category *tree.Node
		current  k8s.Category
		names    map[string]bool
	)
	for _, c := range podTree.Controllers {
		if category == nil || c.Category() != current {
			current = c.Category()
			names = map[string]bool{}
			category = tree.Root(nodeRef{key: "cat/" + string(current), label: current.Plural(), category: true})
			root.Child(category)
		}

		meta := c.GetObjectMeta()
		name := meta.GetName()
		// Ensure somewhat unique names when listing all namespaces.
		if names[name] {
			name = meta.GetNamespace() + "/" + name
		}
		names[name] = true

		// Plain values become leaves; only nodes with children get an
		// open/closed indicator.
		ref := nodeRef{key: "ctrl/" + string(meta.GetUID()), label: name, object: c}
		if len(c.Pods()) == 0 {
			category.Child(ref)
			continue
		}
		ctrl := tree.Root(ref)
		for _, pod := range c.Pods() {
			ctrl.Child(podRef(ref.key, pod))
		}
		category.Child(ctrl)
	}

	for _, n := range root.AllNodes() {
		if ref, ok := refOf(n); ok && closed[ref.key] {
			n.Close()
		}
	}
	return root
}

func podRef(parentKey string, pod *cv1.Pod) nodeRef {
	return nodeRef{key: parentKey + "/pod/" + string(pod.GetUID()), label: pod.GetName(), object: pod}
}

// selectKey moves the tree selection to the node with key, if it exists.
func selectKey(t *tree.Model, key string) bool {
	for _, n := range t.AllNodes() {
		if ref, ok := refOf(n); ok && ref.key == key {
			t.SetYOffset(n.YOffset())
			return true
		}
	}
	return false
}

// recordClosed remembers which visible parent nodes are collapsed.
func recordClosed(t *tree.Model, closed map[string]bool) {
	for _, n := range t.AllNodes() {
		ref, ok := refOf(n)
		if !ok || len(n.ChildNodes()) == 0 {
			continue
		}
		if n.IsOpen() {
			delete(closed, ref.key)
		} else {
			closed[ref.key] = true
		}
	}
}
