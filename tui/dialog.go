package tui

import (
	"errors"
	"fmt"
	"strconv"

	"charm.land/bubbles/v2/key"
	tea "charm.land/bubbletea/v2"
	"charm.land/huh/v2"
	"charm.land/lipgloss/v2"
)

// dialog is a modal form drawn over the main screen. onDone runs when the
// form is submitted and onCancel when it is dismissed with Esc.
type dialog struct {
	title string
	form  *huh.Form
	width int

	confirmed bool
	text      string

	onDone   func(m Model, d *dialog) (Model, tea.Cmd)
	onCancel func(m Model) (Model, tea.Cmd)
}

// setForm builds the dialog's form. Fields bind their values to d, so d must
// already be at its final address.
func (d *dialog) setForm(title string, width int, fields ...huh.Field) {
	keys := huh.NewDefaultKeyMap()
	keys.Quit = key.NewBinding(key.WithKeys("esc", "ctrl+c"))
	d.title, d.width = title, width
	d.form = huh.NewForm(huh.NewGroup(fields...)).
		WithTheme(huh.ThemeFunc(huh.ThemeBase16)).
		WithKeyMap(keys).
		WithShowHelp(false).
		WithWidth(width)
}

func (d *dialog) view() string {
	content := lipgloss.NewStyle().Padding(1, 2).Render(d.form.View())
	return box(content, d.width+6, lipgloss.Height(content)+2, d.title, true)
}

// overlay draws the dialog centred over base.
func overlay(base string, d *dialog, width, height int) string {
	dlg := d.view()
	x := max((width-lipgloss.Width(dlg))/2, 0)
	y := max((height-lipgloss.Height(dlg))/2, 0)
	return lipgloss.NewCanvas(width, height).Compose(lipgloss.NewCompositor(
		lipgloss.NewLayer(base),
		lipgloss.NewLayer(dlg).X(x).Y(y).Z(1),
	)).Render()
}

// buttons is a confirm field without a title, shown under a message. A long
// message in the field's own title would be cut off along with the buttons.
func buttons(affirmative, negative string, value *bool) huh.Field {
	return huh.NewConfirm().Affirmative(affirmative).Negative(negative).Value(value)
}

func confirmDialog(title, message string, onConfirm func(m Model) (Model, tea.Cmd)) *dialog {
	d := &dialog{}
	d.setForm(title, 44, huh.NewNote().Description(message), buttons("Confirm", "Close", &d.confirmed))
	d.onDone = func(m Model, d *dialog) (Model, tea.Cmd) {
		if !d.confirmed {
			return m, nil
		}
		return onConfirm(m)
	}
	return d
}

// pickDialog lets the user pick one of choices, starting on selected.
func pickDialog(title string, choices []string, selected string, onPick func(m Model, choice string) (Model, tea.Cmd)) *dialog {
	width := 30
	for _, c := range choices {
		width = max(width, lipgloss.Width(c)+6)
	}
	d := &dialog{text: selected}
	d.setForm(title, min(width, 70), huh.NewSelect[string]().
		Options(huh.NewOptions(choices...)...).
		Height(min(len(choices)+1, 13)).
		Value(&d.text))
	d.onDone = func(m Model, d *dialog) (Model, tea.Cmd) {
		return onPick(m, d.text)
	}
	return d
}

func numberDialog(title, label string, value int, onSubmit func(m Model, n int) (Model, tea.Cmd)) *dialog {
	d := &dialog{text: strconv.Itoa(value)}
	d.setForm(title, 36, huh.NewInput().
		Title(label).
		CharLimit(6).
		Validate(func(s string) error {
			if _, err := strconv.Atoi(s); err != nil {
				return errors.New("enter a number")
			}
			return nil
		}).
		Value(&d.text))
	d.onDone = func(m Model, d *dialog) (Model, tea.Cmd) {
		n, _ := strconv.Atoi(d.text)
		return onSubmit(m, n)
	}
	return d
}

// errorDialog shows err. With retry set it offers to run it again; a fatal
// error only offers to quit.
func errorDialog(err error, retry func(Model) (Model, tea.Cmd), fatal bool) *dialog {
	message := fmt.Sprintf("Error: %s", err)
	d := &dialog{}
	switch {
	case fatal:
		d.setForm("Error", 56, huh.NewNote().Description(message).Next(true).NextLabel("Quit"))
		quit := func(m Model) (Model, tea.Cmd) { return m, tea.Quit }
		d.onDone = func(m Model, _ *dialog) (Model, tea.Cmd) { return quit(m) }
		d.onCancel = quit
	case retry != nil:
		d.setForm("Error", 56, huh.NewNote().Description(message), buttons("Retry", "Close", &d.confirmed))
		d.onDone = func(m Model, d *dialog) (Model, tea.Cmd) {
			if d.confirmed {
				return retry(m)
			}
			return m, nil
		}
	default:
		d.setForm("Error", 56, huh.NewNote().Description(message).Next(true).NextLabel("Close"))
	}
	return d
}
