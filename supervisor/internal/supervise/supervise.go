// Package supervise runs Postral with the values of its environment file.
package supervise

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"maps"
	"net"
	"net/http"
	"os"
	"os/exec"
	"strings"
	"time"

	"github.com/ubs-platform/postral-core/supervisor/internal/envfile"
)

// Variables set for the application; supervised-process.ts reads them.
const (
	envFileVariable      = "POSTRAL_SUPERVISED_ENV_FILE"
	envDigestVariable    = "POSTRAL_SUPERVISED_ENV_DIGEST"
	rolledBackAtVariable = "POSTRAL_SUPERVISED_ROLLED_BACK_AT"
	runIDVariable        = "POSTRAL_SUPERVISED_RUN_ID"
	tokenVariable        = "POSTRAL_SUPERVISED_RESTART_TOKEN"
)

type State int

const (
	Starting State = iota
	Running
	Stopping
	Failed
)

type Status struct {
	State State
	// URL is the address of the user interface, empty if Postral has none.
	URL string
}

type Options struct {
	EnvFile string
	// Command starts the application, normally node with main.js.
	Command []string
	// Engine5 is the program to run when the file asks for an own Engine5.
	Engine5 string
	// Dir is the working directory of the application.
	Dir string
	// KeepAlive waits for a restart after a crash instead of ending. Without a
	// person who sees the tray icon that is the job of a service manager.
	KeepAlive bool
	// Output gets everything the application prints.
	Output io.Writer
	Log    func(format string, args ...any)
	// OnStatus is called from the goroutine of Run.
	OnStatus func(Status)
	// ReadyTimeout is how long a requested restart may take.
	ReadyTimeout time.Duration
	// StopTimeout is how long the application may take to close.
	StopTimeout time.Duration
}

// Supervisor starts the application again on request. If it does not come up
// after that, the last file that worked is restored: otherwise a wrong
// database address would also take away the page on which it can be corrected.
type Supervisor struct {
	opts    Options
	restart chan struct{}
}

func New(opts Options) *Supervisor {
	if opts.ReadyTimeout <= 0 {
		opts.ReadyTimeout = 2 * time.Minute
	}
	if opts.StopTimeout <= 0 {
		opts.StopTimeout = 15 * time.Second
	}
	if opts.Log == nil {
		opts.Log = func(string, ...any) {}
	}
	if opts.OnStatus == nil {
		opts.OnStatus = func(Status) {}
	}
	return &Supervisor{opts: opts, restart: make(chan struct{}, 1)}
}

func (s *Supervisor) LastGoodFile() string { return s.opts.EnvFile + ".last-good" }
func (s *Supervisor) FailedFile() string   { return s.opts.EnvFile + ".failed" }

// Restart asks for a restart with the current environment file.
func (s *Supervisor) Restart() {
	select {
	case s.restart <- struct{}{}:
	default: // one is already waiting
	}
}

type result struct {
	// restart is set when the application ended because of a request.
	restart bool
	// ready is set when the application was ready before it ended.
	ready bool
	code  int
}

// Run returns the exit code once ctx is done or the application has ended.
func (s *Supervisor) Run(ctx context.Context) int {
	onTrial := false
	rolledBackAt := ""
	for {
		end, err := s.runOnce(ctx, onTrial, rolledBackAt)
		if ctx.Err() != nil {
			return 0
		}
		if err != nil {
			s.opts.Log("Could not start: %v", err)
		}
		if end.restart {
			onTrial, rolledBackAt = true, ""
			continue
		}
		if onTrial && !end.ready {
			// Only once: if the old file does not work either, the cause is elsewhere.
			onTrial = false
			if s.rollBack() {
				rolledBackAt = time.Now().UTC().Format("2006-01-02T15:04:05.000Z")
				continue
			}
		}
		if !s.opts.KeepAlive {
			return end.code
		}
		s.opts.Log("Postral is not running. It can be started again from the tray icon")
		s.opts.OnStatus(Status{State: Failed})
		select {
		case <-ctx.Done():
			return 0
		case <-s.restart:
			onTrial, rolledBackAt = true, ""
		}
	}
}

func (s *Supervisor) runOnce(ctx context.Context, onTrial bool, rolledBackAt string) (result, error) {
	select {
	case <-s.restart: // meant for the run that has just ended
	default:
	}
	failed := result{code: 1}
	content, err := os.ReadFile(s.opts.EnvFile)
	if err != nil {
		return failed, err
	}
	values := envfile.Parse(string(content))
	digest := envfile.Digest(values)
	runID, token := randomText(), randomText()
	env := environment{values}
	status := Status{State: Starting, URL: env.userInterface()}
	s.opts.OnStatus(status)
	if env.get(ownBrokerVariable, "") == "true" {
		broker, err := s.startBroker(ctx)
		if err != nil {
			return failed, err
		}
		defer broker.stop()
		maps.Copy(values, broker.variables())
	}

	cmd := exec.Command(s.opts.Command[0], s.opts.Command[1:]...)
	cmd.Dir = s.opts.Dir
	cmd.Stdout, cmd.Stderr = s.opts.Output, s.opts.Output
	// A process started by the application can keep its output open.
	cmd.WaitDelay = 5 * time.Second
	hideWindow(cmd)
	// The file wins: an installation has a single place for its settings.
	cmd.Env = os.Environ()
	for name, value := range values {
		if !strings.ContainsRune(name+value, 0) {
			cmd.Env = append(cmd.Env, name+"="+value)
		}
	}
	cmd.Env = append(cmd.Env,
		envFileVariable+"="+s.opts.EnvFile,
		envDigestVariable+"="+digest,
		rolledBackAtVariable+"="+rolledBackAt,
		runIDVariable+"="+runID,
		tokenVariable+"="+token,
	)
	// Nothing is ever written to this pipe. Its end tells the application to
	// close, also when the supervisor is killed. Windows has no signal for it.
	alive, err := cmd.StdinPipe()
	if err != nil {
		return failed, err
	}
	if err := cmd.Start(); err != nil {
		return failed, err
	}
	exited := make(chan struct{})
	go func() {
		_ = cmd.Wait()
		close(exited)
	}()

	runCtx, endRun := context.WithCancel(ctx)
	defer endRun()
	ready := make(chan struct{})
	go func() {
		if waitUntilReady(runCtx, env.port(), runID) {
			close(ready)
		}
	}()
	go s.listenForRestart(runCtx, env, runID, token)

	var timeout <-chan time.Time
	if onTrial {
		timer := time.NewTimer(s.opts.ReadyTimeout)
		defer timer.Stop()
		timeout = timer.C
	}
	stop := func() {
		status.State = Stopping
		s.opts.OnStatus(status)
		_ = alive.Close()
		select {
		case <-exited:
		case <-time.After(s.opts.StopTimeout):
			s.opts.Log("The application did not close in time")
			_ = cmd.Process.Kill()
			<-exited
		}
	}

	wasReady := false
	for {
		select {
		case <-ready:
			ready = nil
			timeout = nil
			wasReady = true
			if err := envfile.Write(s.LastGoodFile(), content); err != nil {
				s.opts.Log("Could not keep a copy of the environment file: %v", err)
			}
			s.opts.Log("Postral is ready")
			status.State = Running
			s.opts.OnStatus(status)
		case <-timeout:
			s.opts.Log("The application did not become ready in time")
			_ = cmd.Process.Kill()
			<-exited
			return failed, nil
		case <-s.restart:
			s.opts.Log("Restarting with the current environment file")
			stop()
			return result{restart: true, ready: wasReady}, nil
		case <-ctx.Done():
			stop()
			return result{}, nil
		case <-exited:
			code := cmd.ProcessState.ExitCode()
			s.opts.Log("The application has ended: %v", cmd.ProcessState)
			if code < 0 { // ended by a signal
				code = 1
			}
			return result{code: code, ready: wasReady}, nil
		}
	}
}

// rollBack restores the last file that worked and reports whether it could.
func (s *Supervisor) rollBack() bool {
	good, err := os.ReadFile(s.LastGoodFile())
	if err != nil {
		if !errors.Is(err, os.ErrNotExist) {
			s.opts.Log("Could not restore the environment file: %v", err)
		}
		return false
	}
	failed, err := os.ReadFile(s.opts.EnvFile)
	if err == nil {
		err = envfile.Write(s.FailedFile(), failed)
	} else if errors.Is(err, os.ErrNotExist) {
		err = nil
	}
	if err == nil {
		err = envfile.Write(s.opts.EnvFile, good)
	}
	if err != nil {
		s.opts.Log("Could not restore the environment file: %v", err)
		return false
	}
	s.opts.Log("The restart failed. The previous environment file was restored, the failed one is %s", s.FailedFile())
	return true
}

// environment is what the application sees: the file, then the system.
type environment struct{ values map[string]string }

func (e environment) get(name, fallback string) string {
	value, ok := e.values[name]
	if !ok {
		value = os.Getenv(name)
	}
	if value == "" {
		return fallback
	}
	return value
}

func (e environment) port() string { return e.get("PORT", "3000") }

func (e environment) userInterface() string {
	if e.get("POSTRAL_ALL_IN_ONE", "") != "true" {
		return ""
	}
	return "http://localhost:" + e.port()
}

// UserInterface is the address for an environment file, empty without one.
func UserInterface(envFile string) string {
	content, err := os.ReadFile(envFile)
	if err != nil {
		return ""
	}
	return environment{envfile.Parse(string(content))}.userInterface()
}

// waitUntilReady asks the application itself. The run ID makes sure that it is
// not another one on the same port, or the previous run.
func waitUntilReady(ctx context.Context, port, runID string) bool {
	client := http.Client{Transport: &http.Transport{DisableKeepAlives: true}, Timeout: 5 * time.Second}
	url := "http://" + net.JoinHostPort("127.0.0.1", port) + "/api/installation/run"
	for {
		request, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
		if err != nil {
			return false
		}
		if response, err := client.Do(request); err == nil {
			body, _ := io.ReadAll(io.LimitReader(response.Body, 200))
			response.Body.Close()
			if response.StatusCode == http.StatusOK && string(body) == runID {
				return true
			}
		}
		select {
		case <-ctx.Done():
			return false
		case <-time.After(500 * time.Millisecond):
		}
	}
}

func randomText() string {
	bytes := make([]byte, 24)
	if _, err := rand.Read(bytes); err != nil {
		panic(fmt.Sprintf("no random numbers: %v", err))
	}
	return hex.EncodeToString(bytes)
}
