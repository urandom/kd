// Package markup renders the tview-style colour tags used throughout kd, and
// by its extensions, as ANSI escape sequences.
//
// A tag has the form [foreground:background:attributes], where every part is
// optional and "-" resets that part. Colours are W3C names or #rrggbb, and the
// attributes are any of b(old), d(im), i(talic), l (blink), r(everse),
// s(trikethrough) and u(nderline). Region tags (["id"]) are dropped, and a tag
// followed by "[]" is printed literally (see Escape).
package markup

import (
	"fmt"
	"image/color"
	"regexp"
	"strings"

	"golang.org/x/image/colornames"
)

var (
	colorPattern     = regexp.MustCompile(`^\[([a-zA-Z]+|#[0-9a-zA-Z]{6}|\-)?(:([a-zA-Z]+|#[0-9a-zA-Z]{6}|\-)?(:([bdilrsu]+|\-)?)?)?\]`)
	regionPattern    = regexp.MustCompile(`^\["([a-zA-Z0-9_,;: \-\.]*)"\]`)
	escapePattern    = regexp.MustCompile(`^\[([a-zA-Z0-9_,;: \-\."#]+)\[(\[*)\]`)
	nonEscapePattern = regexp.MustCompile(`(\[[a-zA-Z0-9_,;: \-\."#]+\[*)\]`)
)

// Escape makes text print literally, even if it contains something that looks
// like a tag.
func Escape(text string) string {
	return nonEscapePattern.ReplaceAllString(text, "$1[]")
}

var attrCodes = map[byte]string{'b': "1", 'd': "2", 'i': "3", 'u': "4", 'l': "5", 'r': "7", 's': "9"}

type style struct {
	fg, bg *color.RGBA
	attrs  string
}

func (s style) plain() bool {
	return s.fg == nil && s.bg == nil && s.attrs == ""
}

func (s style) sgr() string {
	codes := []string{"0"}
	for i := range len(s.attrs) {
		codes = append(codes, attrCodes[s.attrs[i]])
	}
	if s.fg != nil {
		codes = append(codes, fmt.Sprintf("38;2;%d;%d;%d", s.fg.R, s.fg.G, s.fg.B))
	}
	if s.bg != nil {
		codes = append(codes, fmt.Sprintf("48;2;%d;%d;%d", s.bg.R, s.bg.G, s.bg.B))
	}
	return "\x1b[" + strings.Join(codes, ";") + "m"
}

// parseColor resolves one colour part of a tag. ok is false when the part
// names a colour that doesn't exist.
func parseColor(part string, current *color.RGBA) (c *color.RGBA, ok bool) {
	switch {
	case part == "":
		return current, true
	case part == "-":
		return nil, true
	case part[0] == '#':
		var rgb color.RGBA
		if _, err := fmt.Sscanf(part, "#%02x%02x%02x", &rgb.R, &rgb.G, &rgb.B); err != nil {
			return nil, false
		}
		return &rgb, true
	}
	rgb, ok := colornames.Map[strings.ToLower(part)]
	if !ok {
		return nil, false
	}
	return &rgb, true
}

// apply returns the style after the tag described by match, which comes from
// colorPattern.
func (s style) apply(match []string) (style, bool) {
	fg, ok := parseColor(match[1], s.fg)
	if !ok {
		return s, false
	}
	bg, ok := parseColor(match[3], s.bg)
	if !ok {
		return s, false
	}
	next := style{fg: fg, bg: bg, attrs: s.attrs}
	switch attrs := match[5]; attrs {
	case "":
	case "-":
		next.attrs = ""
	default:
		for i := range len(attrs) {
			if !strings.ContainsRune(next.attrs, rune(attrs[i])) {
				next.attrs += string(attrs[i])
			}
		}
	}
	return next, true
}

// Render converts tags in text to ANSI escape sequences. Existing escape
// sequences in text are left alone.
func Render(text string) string {
	var (
		b       strings.Builder
		current style
	)
	for i := 0; i < len(text); {
		switch text[i] {
		case '[':
			rest := text[i:]
			if m := escapePattern.FindStringSubmatch(rest); m != nil {
				b.WriteString("[" + m[1] + m[2] + "]")
				i += len(m[0])
				continue
			}
			if m := regionPattern.FindString(rest); m != "" {
				i += len(m)
				continue
			}
			if m := colorPattern.FindStringSubmatch(rest); m != nil {
				if next, ok := current.apply(m); ok {
					if next.plain() {
						if !current.plain() {
							b.WriteString("\x1b[0m")
						}
					} else {
						b.WriteString(next.sgr())
					}
					current = next
					i += len(m[0])
					continue
				}
			}
		case '\n':
			// Keep every line self-contained, so it renders correctly when
			// a view shows only part of the text.
			if !current.plain() {
				b.WriteString("\x1b[0m\n" + current.sgr())
				i++
				continue
			}
		}
		b.WriteByte(text[i])
		i++
	}
	if !current.plain() {
		b.WriteString("\x1b[0m")
	}
	return b.String()
}
