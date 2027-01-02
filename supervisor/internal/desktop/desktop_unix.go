//go:build !windows

// Package desktop has what differs between the desktops.
package desktop

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"strings"
	"syscall"
)

// Available reports whether there is a desktop that can show a tray icon.
func Available() bool {
	return (os.Getenv("DISPLAY") != "" || os.Getenv("WAYLAND_DISPLAY") != "") &&
		(os.Getenv("DBUS_SESSION_BUS_ADDRESS") != "" || os.Getenv("XDG_RUNTIME_DIR") != "")
}

// Open opens an address or a file with the program the user has chosen for it.
func Open(target string) error {
	cmd := exec.Command("xdg-open", target)
	if err := cmd.Start(); err != nil {
		return err
	}
	go func() { _ = cmd.Wait() }()
	return nil
}

// Edit opens a text file for changes.
func Edit(path string) error { return Open(path) }

// Language is the language of the user, such as "tr".
func Language() string {
	for _, name := range []string{"LC_ALL", "LC_MESSAGES", "LANG"} {
		if value := os.Getenv(name); value != "" {
			language, _, _ := strings.Cut(value, "_")
			return strings.ToLower(language)
		}
	}
	return ""
}

// ShowError tells the user why the program ends.
func ShowError(message string) { fmt.Fprintln(os.Stderr, message) }

// ShowMessage tells the user what to do next.
func ShowMessage(message string) { fmt.Fprintln(os.Stderr, message) }

// Lock holds the file until the process ends, or reports that another has it.
func Lock(path string) (held bool, err error) {
	file, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return false, err
	}
	if err := syscall.Flock(int(file.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		file.Close()
		if errors.Is(err, syscall.EWOULDBLOCK) {
			return true, nil
		}
		return false, err
	}
	locked = file
	return false, nil
}

var locked *os.File // closing it would release the lock
