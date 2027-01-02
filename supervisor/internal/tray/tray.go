// Package tray shows Postral in the notification area of the desktop.
package tray

import (
	"runtime"
	"sync"
	"time"

	"fyne.io/systray"

	"github.com/ubs-platform/postral-core/supervisor/internal/supervise"
)

type Actions struct {
	Open    func(url string)
	Restart func()
	Logs    func()
	Quit    func()
}

type Tray struct {
	actions Actions
	texts   texts

	mu       sync.Mutex
	status   supervise.Status
	shown    bool
	opened   time.Time
	line     *systray.MenuItem
	open     *systray.MenuItem
	restart  *systray.MenuItem
	quitting *systray.MenuItem
}

func New(language string, actions Actions) *Tray {
	return &Tray{actions: actions, texts: textsFor(language)}
}

// Run shows the icon until Close. It has to be called from the main goroutine.
func (t *Tray) Run() {
	// Windows reports a double click. The Linux desktops do not: they report
	// every click, so there a single one opens Postral.
	if runtime.GOOS == "windows" {
		systray.SetOnDoubleTapped(t.openUserInterface)
	} else {
		systray.SetOnTapped(t.openUserInterface)
	}
	systray.Run(t.show, nil)
}

func (t *Tray) Close() { systray.Quit() }

// SetStatus can be called at any time, also before the icon is shown.
func (t *Tray) SetStatus(status supervise.Status) {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.status = status
	if t.shown {
		t.refresh()
	}
}

func (t *Tray) show() {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.line = systray.AddMenuItem("", "")
	t.line.Disable()
	systray.AddSeparator()
	t.open = systray.AddMenuItem(t.texts.open, "")
	t.restart = systray.AddMenuItem(t.texts.restart, "")
	logs := systray.AddMenuItem(t.texts.logs, "")
	systray.AddSeparator()
	t.quitting = systray.AddMenuItem(t.texts.quit, "")
	t.shown = true
	t.refresh()

	go func() {
		for {
			select {
			case <-t.open.ClickedCh:
				t.openUserInterface()
			case <-t.restart.ClickedCh:
				t.actions.Restart()
			case <-logs.ClickedCh:
				t.actions.Logs()
			case <-t.quitting.ClickedCh:
				t.quitting.Disable()
				t.actions.Quit()
			}
		}
	}()
}

// refresh is called with the lock held.
func (t *Tray) refresh() {
	text := t.texts.states[t.status.State]
	systray.SetIcon(icon(t.status.State))
	systray.SetTitle("Postral")
	systray.SetTooltip(text)
	t.line.SetTitle(text)
	if t.status.URL == "" {
		t.open.Hide()
	} else {
		t.open.Show()
	}
	enable(t.open, t.status.State == supervise.Running)
	enable(t.restart, t.status.State != supervise.Stopping)
}

func enable(item *systray.MenuItem, enabled bool) {
	if enabled {
		item.Enable()
	} else {
		item.Disable()
	}
}

func (t *Tray) openUserInterface() {
	t.mu.Lock()
	status := t.status
	// A double click on Linux is reported as two clicks.
	repeated := time.Since(t.opened) < time.Second
	if status.State == supervise.Running && status.URL != "" && !repeated {
		t.opened = time.Now()
		t.mu.Unlock()
		t.actions.Open(status.URL)
		return
	}
	t.mu.Unlock()
}
