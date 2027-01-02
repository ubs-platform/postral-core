package logfile

import (
	"os"
	"path/filepath"
	"testing"
)

func TestKeepsTwoParts(t *testing.T) {
	path := filepath.Join(t.TempDir(), "postral.log")
	file, err := Open(path, 10)
	if err != nil {
		t.Fatal(err)
	}
	defer file.file.Close()
	for _, text := range []string{"aaaaaa", "bbbbbb", "cccc", "dddddd"} {
		if n, err := file.Write([]byte(text)); n != len(text) || err != nil {
			t.Fatal(n, err)
		}
	}
	last, _ := os.ReadFile(path)
	before, _ := os.ReadFile(path + ".1")
	if string(last) != "dddddd" || string(before) != "bbbbbbcccc" {
		t.Fatalf("%q %q", last, before)
	}
}
