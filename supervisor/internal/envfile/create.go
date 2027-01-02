package envfile

import (
	"crypto/rand"
	"errors"
	"fmt"
	"os"
	"regexp"
)

// Create writes the environment file of a new installation from the template,
// with secrets of its own. An existing file is never touched.
func Create(template, path string) error {
	if _, err := os.Lstat(path); !errors.Is(err, os.ErrNotExist) {
		if err == nil {
			err = os.ErrExist
		}
		return err
	}
	content, err := os.ReadFile(template)
	if err != nil {
		return err
	}
	return Write(path, emptySecret.ReplaceAllFunc(content, func(line []byte) []byte {
		secret := make([]byte, 32)
		if _, err := rand.Read(secret); err != nil {
			panic(err)
		}
		return fmt.Appendf(nil, "%s%x", line, secret)
	}))
}

var emptySecret = regexp.MustCompile(`(?m)^NX_SECRET_(JWT|PW)=$`)
