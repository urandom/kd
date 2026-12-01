package tui

import (
	"strconv"
	"strings"

	"charm.land/lipgloss/v2"
	"github.com/charmbracelet/x/ansi"
)

var (
	colorAccent    = lipgloss.Color("6") // cyan, like the F-key labels in Midnight Commander
	colorCategory  = lipgloss.Color("#ff7f50")
	colorSecondary = lipgloss.Color("3")

	styleTitle        = lipgloss.NewStyle().Bold(true)
	styleStatus       = lipgloss.NewStyle().Foreground(colorSecondary)
	styleKeyNumber    = lipgloss.NewStyle().Foreground(lipgloss.Color("7")).Background(lipgloss.Color("0"))
	styleKeyLabel     = lipgloss.NewStyle().Foreground(lipgloss.Color("0")).Background(colorAccent)
	styleSelected     = lipgloss.NewStyle().Foreground(lipgloss.Color("0")).Background(colorAccent)
	styleSelectedBlur = lipgloss.NewStyle().Foreground(lipgloss.Color("0")).Background(lipgloss.Color("7"))
	styleHeader       = lipgloss.NewStyle().Foreground(lipgloss.Color("3")).Bold(true)
)

// box draws content inside a border with title centred in the top edge. The
// border is double when the box is focused, like the active panel in
// Midnight Commander. Content is clipped or padded to fit.
func box(content string, width, height int, title string, focused bool) string {
	if width < 2 || height < 2 {
		return ""
	}
	border := lipgloss.NormalBorder()
	if focused {
		border = lipgloss.DoubleBorder()
	}
	inner := width - 2

	title = ansi.Truncate(title, max(inner-2, 0), "…")
	if title != "" {
		title = styleTitle.Render(title)
	}
	fill := inner - lipgloss.Width(title)
	left := fill / 2

	var b strings.Builder
	b.WriteString(border.TopLeft + strings.Repeat(border.Top, left) + title +
		strings.Repeat(border.Top, fill-left) + border.TopRight + "\n")

	lines := strings.Split(content, "\n")
	for i := range height - 2 {
		line := ""
		if i < len(lines) {
			line = fit(lines[i], inner)
		} else {
			line = strings.Repeat(" ", inner)
		}
		b.WriteString(border.Left + line + border.Right + "\n")
	}
	b.WriteString(border.BottomLeft + strings.Repeat(border.Bottom, inner) + border.BottomRight)
	return b.String()
}

// fit truncates or pads a line, which may contain escape sequences, to
// exactly width cells.
func fit(line string, width int) string {
	line = ansi.Truncate(line, width, "")
	if w := lipgloss.Width(line); w < width {
		line += strings.Repeat(" ", width-w)
	}
	return line
}

// action is an entry in the bottom F-key bar.
type action struct {
	number int
	label  string
}

// span is the horizontal extent of an action in the rendered bar, used to
// map mouse clicks back to actions.
type span struct {
	start, end int
	number     int
}

func renderActionBar(actions []action, width int) (string, []span) {
	var (
		b     strings.Builder
		spans []span
		x     int
	)
	for i, a := range actions {
		number := strconv.Itoa(a.number)
		if i > 0 {
			number = " " + number
		}
		start := x
		b.WriteString(styleKeyNumber.Render(number) + styleKeyLabel.Render(a.label))
		x += len(number) + len(a.label)
		spans = append(spans, span{start, x, a.number})
	}
	return fit(b.String(), width), spans
}
