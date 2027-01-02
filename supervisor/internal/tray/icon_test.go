package tray

import (
	"bytes"
	"encoding/binary"
	"image"
	"image/color"
	"image/png"
	"testing"

	"github.com/ubs-platform/postral-core/supervisor/internal/supervise"
)

func TestIconsDiffer(t *testing.T) {
	running, failed, starting := icon(supervise.Running), icon(supervise.Failed), icon(supervise.Starting)
	if bytes.Equal(running, failed) || bytes.Equal(running, starting) || bytes.Equal(failed, starting) {
		t.Fatal("two states have the same icon")
	}
	if _, err := png.Decode(bytes.NewReader(failed)); err != nil && !bytes.HasPrefix(failed, []byte{0, 0, 1, 0}) {
		t.Fatal(err)
	}
}

func TestEncodeICO(t *testing.T) {
	picture := image.NewNRGBA(image.Rect(0, 0, 32, 32))
	picture.SetNRGBA(0, 31, color.NRGBA{R: 1, G: 2, B: 3, A: 4})
	got := encodeICO(picture)
	if size := binary.LittleEndian.Uint32(got[14:]); len(got) != 22+int(size) {
		t.Fatalf("%d bytes, the entry says %d", len(got), size)
	}
	if !bytes.Equal(got[62:66], []byte{3, 2, 1, 4}) { // the lowest row comes first
		t.Fatalf("first pixel %v", got[62:66])
	}
}
