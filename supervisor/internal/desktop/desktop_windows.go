// Package desktop has what differs between the desktops.
package desktop

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"strings"

	"golang.org/x/sys/windows"
)

// Available reports whether there is a desktop that can show a tray icon. A
// Windows service runs in session 0, which has none.
func Available() bool {
	var session uint32
	err := windows.ProcessIdToSessionId(windows.GetCurrentProcessId(), &session)
	return err == nil && session != 0
}

// Open opens an address or a file with the program the user has chosen for it.
func Open(target string) error {
	path, err := windows.UTF16PtrFromString(target)
	if err != nil {
		return err
	}
	return windows.ShellExecute(0, nil, path, nil, nil, windows.SW_SHOWNORMAL)
}

// Edit opens a text file for changes. No program belongs to .env files.
func Edit(path string) error { return exec.Command("notepad.exe", path).Start() }

// Language is the language of the user, such as "tr".
func Language() string {
	languages, err := windows.GetUserPreferredUILanguages(windows.MUI_LANGUAGE_NAME)
	if err != nil || len(languages) == 0 {
		return ""
	}
	language, _, _ := strings.Cut(languages[0], "-")
	return strings.ToLower(language)
}

// ShowError tells the user why the program ends. There is no console.
func ShowError(message string) { show(message, windows.MB_ICONERROR) }

// ShowMessage tells the user what to do next.
func ShowMessage(message string) { show(message, windows.MB_ICONINFORMATION) }

func show(message string, icon uint32) {
	fmt.Fprintln(os.Stderr, message)
	if !Available() {
		return
	}
	text, _ := windows.UTF16PtrFromString(message)
	title, _ := windows.UTF16PtrFromString("Postral Supervisor")
	_, _ = windows.MessageBox(0, text, title, windows.MB_OK|icon)
}

// Lock holds the file until the process ends, or reports that another has it.
func Lock(path string) (held bool, err error) {
	file, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return false, err
	}
	err = windows.LockFileEx(windows.Handle(file.Fd()),
		windows.LOCKFILE_EXCLUSIVE_LOCK|windows.LOCKFILE_FAIL_IMMEDIATELY, 0, 1, 0, new(windows.Overlapped))
	if err != nil {
		file.Close()
		if errors.Is(err, windows.ERROR_LOCK_VIOLATION) {
			return true, nil
		}
		return false, err
	}
	locked = file
	return false, nil
}

var locked *os.File // closing it would release the lock
