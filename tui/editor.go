package tui

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"strings"
	"time"

	tea "charm.land/bubbletea/v2"
	"github.com/urandom/kd/k8s"
	kerrs "k8s.io/apimachinery/pkg/api/errors"
	"sigs.k8s.io/yaml"
)

const editPreamble = `# Please edit the object below. Lines beginning with a '#' will be ignored,
# and an empty file will abort the edit. If an error occurs while saving this file will be
# reopened with the relevant failures.
#
`

// editorCommand builds the command for $EDITOR, which may include arguments.
func editorCommand(path string) *exec.Cmd {
	args := strings.Fields(os.Getenv("EDITOR"))
	if len(args) == 0 {
		args = []string{"vi"}
	}
	return exec.Command(args[0], append(args[1:], path)...)
}

func writeTemp(pattern string, data []byte) (string, error) {
	f, err := os.CreateTemp("", pattern)
	if err != nil {
		return "", fmt.Errorf("creating temporary file: %w", err)
	}
	defer f.Close()
	if _, err := f.Write(data); err != nil {
		os.Remove(f.Name())
		return "", fmt.Errorf("writing temporary file: %w", err)
	}
	return f.Name(), nil
}

// editObject opens object as YAML in the external editor. message, if set, is
// shown at the top of the file, and edited, if set, replaces the object's
// current YAML so a failed edit isn't lost.
func editObject(object k8s.ObjectMetaGetter, edited []byte, message string) tea.Cmd {
	if c, ok := object.(k8s.Controller); ok {
		object = c.Controller()
	}
	body := edited
	if body == nil {
		var err error
		if body, err = yaml.Marshal(object); err != nil {
			return func() tea.Msg { return doneMsg{err: err} }
		}
	}
	data := []byte(editPreamble)
	if message != "" {
		data = append(data, []byte("# "+message+"\n")...)
	}
	data = append(data, body...)

	path, err := writeTemp("kd-*.yaml", data)
	if err != nil {
		return func() tea.Msg { return doneMsg{err: err} }
	}
	return tea.ExecProcess(editorCommand(path), func(err error) tea.Msg {
		return editedMsg{path: path, object: object, sent: data, err: err}
	})
}

// applyEdit reads back the edited file and updates the object. An update the
// API server rejects reopens the editor with its message. Every result is
// labelled labelUpdating, which the caller shows while the command runs.
func applyEdit(client *k8s.Client, msg editedMsg) tea.Cmd {
	defer os.Remove(msg.path)
	if msg.err != nil {
		return func() tea.Msg { return doneMsg{label: labelUpdating, err: fmt.Errorf("running editor: %w", msg.err)} }
	}
	updated, err := os.ReadFile(msg.path)
	if err != nil {
		return func() tea.Msg { return doneMsg{label: labelUpdating, err: fmt.Errorf("reading edited file: %w", err)} }
	}
	if bytes.Equal(updated, msg.sent) || len(bytes.TrimSpace(stripComments(updated))) == 0 {
		return nil
	}

	return func() tea.Msg {
		data, err := yaml.YAMLToJSON(updated)
		if err != nil {
			return updateFailedMsg{msg.object, stripComments(updated), "invalid YAML: " + err.Error()}
		}
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		err = client.UpdateObject(ctx, msg.object, data)
		var statusErr *kerrs.StatusError
		if errors.As(err, &statusErr) {
			first := strings.SplitN(statusErr.ErrStatus.Message, "\n", 2)[0]
			return updateFailedMsg{msg.object, stripComments(updated), first}
		}
		var unsupported k8s.UnsupportedObjectError
		if errors.As(err, &unsupported) {
			err = fmt.Errorf("update not supported on %s: %w", unsupported.TypeName, err)
		}
		return doneMsg{label: labelUpdating, err: err}
	}
}

func stripComments(data []byte) []byte {
	var out [][]byte
	for _, line := range bytes.Split(data, []byte("\n")) {
		if !bytes.HasPrefix(bytes.TrimSpace(line), []byte("#")) {
			out = append(out, line)
		}
	}
	return bytes.Join(out, []byte("\n"))
}

// viewText opens text read-only in the external editor.
func viewText(text string) tea.Cmd {
	path, err := writeTemp("kd-*.log", []byte(text))
	if err != nil {
		return func() tea.Msg { return doneMsg{err: err} }
	}
	return tea.ExecProcess(editorCommand(path), func(err error) tea.Msg {
		os.Remove(path)
		if err != nil {
			err = fmt.Errorf("running editor: %w", err)
		}
		return doneMsg{err: err}
	})
}
