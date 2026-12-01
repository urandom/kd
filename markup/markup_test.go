package markup

import "testing"

func TestEscape(t *testing.T) {
	tests := map[string]string{
		"plain":          "plain",
		"[red]":          "[red[]",
		"[INFO] started": "[INFO[] started",
		`["region"]`:     `["region"[]`,
		"a[1]b":          "a[1[]b",
		"[]":             "[]",
		"already [x[]":   "already [x[[]",
	}
	for in, want := range tests {
		if got := Escape(in); got != want {
			t.Errorf("Escape(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestRender(t *testing.T) {
	const (
		reset = "\x1b[0m"
	)
	tests := []struct {
		name, in, want string
	}{
		{"plain text", "hello", "hello"},
		{"foreground", "[red]x", "\x1b[0;38;2;255;0;0mx" + reset},
		{"fg, bg and bold", "[white:black:b]x", "\x1b[0;1;38;2;255;255;255;48;2;0;0;0mx" + reset},
		{"attrs only", "[::b]x[::-]y", "\x1b[0;1mx\x1b[0my"},
		{"reset fg", "[red]a[-]b", "\x1b[0;38;2;255;0;0ma\x1b[0mb"},
		{"keep bg when only fg changes", "[:blue]a[red]b",
			"\x1b[0;48;2;0;0;255ma\x1b[0;38;2;255;0;0;48;2;0;0;255mb" + reset},
		{"hex colour", "[#00ff00]x", "\x1b[0;38;2;0;255;0mx" + reset},
		{"region tags are dropped", `["1"]a[""]`, "a"},
		{"escaped tag is literal", "[red[]", "[red]"},
		{"escaped round trip", Escape("[INFO] ok"), "[INFO] ok"},
		{"unknown colour is literal", "[INFO] ok", "[INFO] ok"},
		{"style is re-applied after newlines", "[red]a\nb",
			"\x1b[0;38;2;255;0;0ma" + reset + "\n\x1b[0;38;2;255;0;0mb" + reset},
		{"raw ANSI passes through", "\x1b[31mx\x1b[0m", "\x1b[31mx\x1b[0m"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := Render(tt.in); got != tt.want {
				t.Errorf("Render(%q)\n got %q\nwant %q", tt.in, got, tt.want)
			}
		})
	}
}
