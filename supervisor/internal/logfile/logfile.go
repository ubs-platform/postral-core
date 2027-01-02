// Package logfile writes a log that cannot fill the disk.
package logfile

import (
	"os"
	"sync"
)

// File keeps the last part of the log and, as path.1, the part before.
type File struct {
	path  string
	limit int64

	mu   sync.Mutex
	file *os.File
	size int64
}

func Open(path string, limit int64) (*File, error) {
	f := &File{path: path, limit: limit}
	return f, f.open()
}

func (f *File) open() error {
	// It can have personal data of customers.
	file, err := os.OpenFile(f.path, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	info, err := file.Stat()
	if err != nil {
		file.Close()
		return err
	}
	f.file, f.size = file, info.Size()
	return nil
}

// Write never fails: a full disk must not stop the application.
func (f *File) Write(text []byte) (int, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.file != nil && f.size > 0 && f.size+int64(len(text)) > f.limit {
		f.file.Close()
		f.file = nil
		_ = os.Rename(f.path, f.path+".1")
	}
	if f.file == nil && f.open() != nil {
		return len(text), nil
	}
	written, _ := f.file.Write(text)
	f.size += int64(written)
	return len(text), nil
}
