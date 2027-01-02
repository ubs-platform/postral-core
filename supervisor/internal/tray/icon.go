package tray

import (
	"bytes"
	_ "embed"
	"encoding/binary"
	"image"
	"image/color"
	"image/draw"
	"image/png"
	"runtime"

	"github.com/ubs-platform/postral-core/supervisor/internal/supervise"
)

//go:embed postral.png
var logo []byte

// icon returns the logo, with a colored dot unless Postral is running.
func icon(state supervise.State) []byte {
	source, err := png.Decode(bytes.NewReader(logo))
	if err != nil {
		panic(err) // embedded, so only a broken build
	}
	picture := image.NewNRGBA(image.Rect(0, 0, source.Bounds().Dx(), source.Bounds().Dy()))
	draw.Draw(picture, picture.Bounds(), source, source.Bounds().Min, draw.Src)
	switch state {
	case supervise.Failed:
		drawDot(picture, color.NRGBA{R: 0xe5, G: 0x39, B: 0x35, A: 0xff})
	case supervise.Starting, supervise.Stopping:
		drawDot(picture, color.NRGBA{R: 0xff, G: 0xb3, B: 0x00, A: 0xff})
	}
	if runtime.GOOS == "windows" {
		return encodeICO(picture)
	}
	var out bytes.Buffer
	_ = png.Encode(&out, picture)
	return out.Bytes()
}

// drawDot draws a dot with a white border in the lower right corner.
func drawDot(picture *image.NRGBA, fill color.NRGBA) {
	size := picture.Bounds().Dx()
	radius := size / 4
	center := size - radius - 1
	for y := range size {
		for x := range size {
			distance := (x-center)*(x-center) + (y-center)*(y-center)
			if distance <= (radius-2)*(radius-2) {
				picture.SetNRGBA(x, y, fill)
			} else if distance <= radius*radius {
				picture.SetNRGBA(x, y, color.NRGBA{R: 0xff, G: 0xff, B: 0xff, A: 0xff})
			}
		}
	}
}

// encodeICO writes an icon with a single 32 bit picture, as Windows wants it.
func encodeICO(picture *image.NRGBA) []byte {
	width, height := picture.Bounds().Dx(), picture.Bounds().Dy()
	maskRow := (width + 31) / 32 * 4
	size := 40 + width*height*4 + maskRow*height
	var out bytes.Buffer
	write := func(values ...any) {
		for _, value := range values {
			_ = binary.Write(&out, binary.LittleEndian, value)
		}
	}
	// The directory with its only entry.
	write(uint16(0), uint16(1), uint16(1))
	write(uint8(width), uint8(height), uint8(0), uint8(0), uint16(1), uint16(32), uint32(size), uint32(22))
	// BITMAPINFOHEADER; the height counts the mask too.
	write(uint32(40), int32(width), int32(height*2), uint16(1), uint16(32), uint32(0), uint32(0), int32(0), int32(0), uint32(0), uint32(0))
	for y := height - 1; y >= 0; y-- {
		for x := range width {
			pixel := picture.NRGBAAt(x, y)
			out.Write([]byte{pixel.B, pixel.G, pixel.R, pixel.A})
		}
	}
	out.Write(make([]byte, maskRow*height)) // the alpha channel decides
	return out.Bytes()
}
