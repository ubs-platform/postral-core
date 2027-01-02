// Postral Supervisor runs an installed Postral and shows it in the tray.
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"runtime"
	"syscall"
	"time"

	"github.com/ubs-platform/postral-core/supervisor/internal/desktop"
	"github.com/ubs-platform/postral-core/supervisor/internal/envfile"
	"github.com/ubs-platform/postral-core/supervisor/internal/logfile"
	"github.com/ubs-platform/postral-core/supervisor/internal/supervise"
	"github.com/ubs-platform/postral-core/supervisor/internal/tray"
)

const maxLogSize = 10 << 20

func main() {
	os.Exit(run())
}

func run() int {
	app := flag.String("app", "", "main.js of Postral (default: beside this program)")
	env := flag.String("env", os.Getenv("POSTRAL_ENV_FILE"), "environment file (default: postral.env beside main.js, or POSTRAL_ENV_FILE)")
	node := flag.String("node", "", "Node.js program (default: beside this program, then the one of the system)")
	engine5 := flag.String("engine5", "", "Engine5 program for POSTRAL_OWN_ENGINE5=true (default: beside this program)")
	noTray := flag.Bool("no-tray", false, "do not show a tray icon, and end when Postral crashes")
	flag.Parse()

	paths, err := findPaths(*app, *env, *node, *engine5)
	var created *createdError
	if errors.As(err, &created) {
		if !*noTray && desktop.Available() {
			_ = desktop.Edit(created.path)
		}
		desktop.ShowMessage(err.Error())
		return 1
	}
	if err != nil {
		desktop.ShowError(err.Error())
		return 1
	}
	withTray := !*noTray && desktop.Available()

	held, err := desktop.Lock(paths.env + ".lock")
	if err != nil {
		desktop.ShowError(err.Error())
		return 1
	}
	if held {
		// Started once more from the menu: what the user wants is to see it.
		if url := supervise.UserInterface(paths.env); withTray && url != "" {
			if desktop.Open(url) == nil {
				return 0
			}
		}
		desktop.ShowError("Postral Supervisor is already running for " + paths.env)
		return 1
	}

	var output io.Writer = os.Stdout
	logPath := filepath.Join(filepath.Dir(paths.env), "postral.log")
	// A service manager keeps the output itself. On Windows there is no output.
	if withTray || runtime.GOOS == "windows" {
		file, err := logfile.Open(logPath, maxLogSize)
		if err != nil {
			desktop.ShowError(err.Error())
			return 1
		}
		output = both{file, os.Stdout}
	}
	log := func(format string, args ...any) {
		fmt.Fprintf(output, "%s [Supervisor] %s\n", time.Now().Format(time.DateTime), fmt.Sprintf(format, args...))
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	options := supervise.Options{
		EnvFile: paths.env, Command: []string{paths.node, paths.app}, Dir: filepath.Dir(paths.env),
		Engine5:   paths.engine5,
		KeepAlive: withTray, Output: output, Log: log,
	}
	if !withTray {
		return supervise.New(options).Run(ctx)
	}

	var supervisor *supervise.Supervisor
	icon := tray.New(desktop.Language(), tray.Actions{
		Open:    func(url string) { openOrLog(url, log) },
		Logs:    func() { openOrLog(logPath, log) },
		Restart: func() { supervisor.Restart() },
		Quit:    stop,
	})
	options.OnStatus = icon.SetStatus
	supervisor = supervise.New(options)
	code := make(chan int, 1)
	go func() {
		code <- supervisor.Run(ctx)
		icon.Close()
	}()
	icon.Run()
	stop() // the desktop can close the icon too, for example at a logoff
	return <-code
}

func openOrLog(target string, log func(string, ...any)) {
	if err := desktop.Open(target); err != nil {
		log("Could not open %s: %v", target, err)
	}
}

// both writes to the log and, where there is one, to the console.
type both struct{ log, console io.Writer }

func (b both) Write(text []byte) (int, error) {
	_, _ = b.console.Write(text)
	return b.log.Write(text)
}

// createdError ends the first start of an installation: the new file has no
// database password yet.
type createdError struct{ path string }

func (e *createdError) Error() string {
	if desktop.Language() == "tr" {
		return "Ayar dosyası oluşturuldu: " + e.path +
			"\n\nVeritabanı şifresini ve ilk yöneticinin şifresi ile e-postasını yazıp kaydedin, sonra Postral Supervisor'ı yeniden açın."
	}
	return "The environment file was created: " + e.path +
		"\n\nFill in the database password and the password and e-mail of the first administrator, then start Postral Supervisor again."
}

// engine5 is empty when there is none, as it is optional.
type paths struct{ app, env, node, engine5 string }

func findPaths(app, env, node, engine5 string) (paths, error) {
	program, err := os.Executable()
	if err != nil {
		return paths{}, err
	}
	if resolved, err := filepath.EvalSymlinks(program); err == nil {
		program = resolved
	}
	folder := filepath.Dir(program)
	if app == "" {
		app = filepath.Join(folder, "main.js")
	}
	if app, err = existing(app, "Postral"); err != nil {
		return paths{}, err
	}
	if env == "" {
		env = filepath.Join(filepath.Dir(app), "postral.env")
	}
	if template := filepath.Join(filepath.Dir(app), "postral.env.example"); !isFile(env) && isFile(template) {
		if err := envfile.Create(template, env); err != nil {
			return paths{}, err
		}
		return paths{}, &createdError{env}
	}
	if env, err = existing(env, "The environment file"); err != nil {
		return paths{}, err
	}
	suffix := ""
	if runtime.GOOS == "windows" {
		suffix = ".exe"
	}
	if node == "" {
		node = "node" + suffix
		if beside := filepath.Join(folder, node); isFile(beside) {
			node = beside
		}
	}
	if engine5 != "" {
		if engine5, err = existing(engine5, "Engine5"); err != nil {
			return paths{}, err
		}
	} else if beside := filepath.Join(folder, "engine5"+suffix); isFile(beside) {
		engine5 = beside
	}
	if node, err = exec.LookPath(node); err != nil {
		return paths{}, fmt.Errorf("Node.js was not found: %w", err)
	}
	if node, err = filepath.Abs(node); err != nil {
		return paths{}, err
	}
	return paths{app: app, env: env, node: node, engine5: engine5}, nil
}

func existing(path, what string) (string, error) {
	path, err := filepath.Abs(path)
	if err == nil && !isFile(path) {
		err = fmt.Errorf("%s was not found: %s", what, path)
	}
	return path, err
}

func isFile(path string) bool {
	info, err := os.Stat(path)
	return err == nil && !info.IsDir()
}
