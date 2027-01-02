// Package envfile reads the environment file of an installation. Postral
// edits the same file with Node, so both must read it in the same way.
package envfile

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

// Parse reads the content as parseEnv of node:util does, including where that
// one skips leading spaces and where it does not. The test compares the two.
func Parse(content string) map[string]string {
	values := map[string]string{}
	rest := trim(strings.ReplaceAll(content, "\r", ""))
	for rest != "" {
		if rest[0] == '\n' {
			rest = rest[1:]
			continue
		}
		if rest[0] == '#' {
			_, rest = cutLine(rest)
			continue
		}
		equal := strings.IndexByte(rest, '=')
		newline := strings.IndexByte(rest, '\n')
		if equal < 0 || (newline >= 0 && newline < equal) {
			if newline < 0 {
				break
			}
			rest = trim(rest[newline+1:])
			continue
		}
		name := trim(rest[:equal])
		rest = rest[equal+1:]
		if rest == "" || rest[0] == '\n' {
			// Node keeps "export " here, as strange as it is.
			values[name] = ""
			continue
		}
		rest = trim(rest)
		if name == "" {
			continue
		}
		name = trim(strings.TrimPrefix(name, "export "))
		if rest == "" {
			values[name] = ""
			break
		}

		quote := rest[0]
		if quote == '"' || quote == '\'' || quote == '`' {
			if end := strings.IndexByte(rest[1:], quote); end >= 0 {
				value := rest[1 : end+1]
				if quote == '"' {
					value = strings.ReplaceAll(value, `\n`, "\n")
				}
				values[name] = value
				_, rest = cutLine(rest[end+2:])
				continue
			}
			// Without a closing quote, # does not start a comment.
			values[name], rest = cutLine(rest)
			rest = trim(rest)
			continue
		}
		var line string
		line, rest = cutLine(rest)
		if comment := strings.IndexByte(line, '#'); comment >= 0 {
			line = line[:comment]
		}
		values[name] = trim(line)
		rest = trim(rest)
	}
	return values
}

func trim(text string) string { return strings.Trim(text, " \t\n") }

func cutLine(text string) (line, rest string) {
	line, rest, _ = strings.Cut(text, "\n")
	return line, rest
}

// Digest is the same for files with the same values, whatever their comments
// and order. env-file.ts calculates it in the same way.
func Digest(values map[string]string) string {
	names := make([]string, 0, len(values))
	for name := range values {
		names = append(names, name)
	}
	sort.Strings(names)
	hash := sha256.New()
	for _, name := range names {
		hash.Write([]byte(name + "\x00" + values[name] + "\x00"))
	}
	return hex.EncodeToString(hash.Sum(nil))
}

// Write replaces the file in one step, so that a crash cannot leave half of
// it. A new file is private, an existing one keeps its mode.
func Write(path string, content []byte) error {
	mode := fs.FileMode(0o600)
	if target, err := filepath.EvalSymlinks(path); err == nil {
		path = target
	}
	if info, err := os.Stat(path); err == nil {
		mode = info.Mode().Perm()
	} else if !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	temporary, err := os.CreateTemp(filepath.Dir(path), filepath.Base(path)+".*.tmp")
	if err != nil {
		return err
	}
	defer os.Remove(temporary.Name())
	_, err = temporary.Write(content)
	if err == nil {
		err = temporary.Chmod(mode)
	}
	if closeErr := temporary.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	return os.Rename(temporary.Name(), path)
}
