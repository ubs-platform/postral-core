package supervise

import (
	"bufio"
	"context"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

// The test binary stands in for the application; MODE decides how it starts.
func TestMain(m *testing.M) {
	if os.Getenv(runIDVariable) == "" {
		os.Exit(m.Run())
	}
	log := func(text string) {
		file, _ := os.OpenFile(os.Getenv("LOG"), os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600)
		fmt.Fprintln(file, text)
		file.Close()
	}
	mode := os.Getenv("MODE")
	log(fmt.Sprintf("start %s %v", mode, os.Getenv(rolledBackAtVariable) != ""))
	if mode == "crash" {
		os.Exit(3)
	}
	if mode != "hang" {
		http.HandleFunc("/api/installation/run", func(w http.ResponseWriter, _ *http.Request) {
			io.WriteString(w, os.Getenv(runIDVariable))
		})
		http.HandleFunc("/crash", func(http.ResponseWriter, *http.Request) { os.Exit(7) })
		go func() {
			fmt.Println(http.ListenAndServe("127.0.0.1:"+os.Getenv("PORT"), nil))
			os.Exit(9)
		}()
	}
	bufio.NewReader(os.Stdin).ReadByte() // blocks until the pipe is closed
	if mode == "stuck" {
		time.Sleep(time.Minute)
	}
	log("stop")
	os.Exit(0)
}

type fixture struct {
	*Supervisor
	t      *testing.T
	dir    string
	port   int
	cancel context.CancelFunc
	code   chan int
	states chan State
}

func newFixture(t *testing.T, keepAlive bool) *fixture {
	t.Helper()
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	f := &fixture{t: t, dir: t.TempDir(), port: listener.Addr().(*net.TCPAddr).Port,
		code: make(chan int, 1), states: make(chan State, 100)}
	listener.Close()
	f.Supervisor = New(Options{
		EnvFile: filepath.Join(f.dir, "postral.env"), Command: []string{os.Args[0]}, Dir: f.dir,
		KeepAlive: keepAlive, Output: io.Discard, Log: t.Logf,
		OnStatus:     func(status Status) { f.states <- status.State },
		ReadyTimeout: 1500 * time.Millisecond, StopTimeout: time.Second,
	})
	return f
}

func (f *fixture) write(mode string) {
	content := fmt.Sprintf("MODE=%s\nLOG='%s'\nPORT=%d\n", mode, filepath.Join(f.dir, "log"), f.port)
	if err := os.WriteFile(f.opts.EnvFile, []byte(content), 0o600); err != nil {
		f.t.Fatal(err)
	}
}

func (f *fixture) start(mode string) {
	f.write(mode)
	ctx, cancel := context.WithCancel(context.Background())
	f.cancel = cancel
	ended := make(chan struct{})
	go func() { f.code <- f.Run(ctx); close(ended) }()
	f.t.Cleanup(func() { cancel(); <-ended })
}

func (f *fixture) waitFor(state State) {
	f.t.Helper()
	timeout := time.After(10 * time.Second)
	for {
		select {
		case got := <-f.states:
			if got == state {
				return
			}
		case <-timeout:
			f.t.Fatalf("state %d not reached, log: %q", state, f.log())
		}
	}
}

func (f *fixture) expectCode(want int) {
	f.t.Helper()
	select {
	case got := <-f.code:
		if got != want {
			f.t.Fatalf("exit code %d, want %d", got, want)
		}
	case <-time.After(10 * time.Second):
		f.t.Fatal("did not end")
	}
}

func (f *fixture) log() []string {
	content, _ := os.ReadFile(filepath.Join(f.dir, "log"))
	return strings.Split(strings.TrimSpace(string(content)), "\n")
}

func (f *fixture) expectLog(want ...string) {
	f.t.Helper()
	if got := f.log(); !slices.Equal(got, want) {
		f.t.Fatalf("log %q, want %q", got, want)
	}
}

func (f *fixture) expectMode(path, mode string) {
	f.t.Helper()
	content, _ := os.ReadFile(path)
	if !strings.Contains(string(content), "MODE="+mode+"\n") {
		f.t.Fatalf("%s: %q, want mode %s", path, content, mode)
	}
}

func TestStartsAgainWithTheChangedFile(t *testing.T) {
	t.Parallel()
	f := newFixture(t, false)
	f.start("one")
	f.waitFor(Running)
	f.write("two")
	f.Restart()
	f.waitFor(Running)
	f.expectLog("start one false", "stop", "start two false")
	f.expectMode(f.LastGoodFile(), "two")
}

func TestRestoresThePreviousFile(t *testing.T) {
	for _, mode := range []string{"crash", "hang"} {
		t.Run(mode, func(t *testing.T) {
			t.Parallel()
			f := newFixture(t, false)
			f.start("one")
			f.waitFor(Running)
			f.write(mode)
			f.Restart()
			f.waitFor(Running)
			f.expectLog("start one false", "stop", "start "+mode+" false", "start one true")
			f.expectMode(f.opts.EnvFile, "one")
			f.expectMode(f.FailedFile(), mode)
		})
	}
}

func TestDoesNotRestoreAnythingWhenTheFirstStartFails(t *testing.T) {
	t.Parallel()
	f := newFixture(t, false)
	f.start("crash")
	f.expectCode(3)
	f.expectMode(f.opts.EnvFile, "crash")
}

func TestEndsWithTheApplicationWhenThatCrashesLater(t *testing.T) {
	t.Parallel()
	f := newFixture(t, false)
	f.start("one")
	f.waitFor(Running)
	http.Get(fmt.Sprintf("http://127.0.0.1:%d/crash", f.port))
	f.expectCode(7)
	f.expectLog("start one false")
}

func TestStopsTheApplicationWhenItIsStoppedItself(t *testing.T) {
	t.Parallel()
	f := newFixture(t, false)
	f.start("one")
	f.waitFor(Running)
	f.cancel()
	f.expectCode(0)
	f.expectLog("start one false", "stop")
}

func TestKillsAnApplicationThatDoesNotClose(t *testing.T) {
	t.Parallel()
	f := newFixture(t, false)
	f.start("stuck")
	f.waitFor(Running)
	f.cancel()
	f.expectCode(0)
	f.expectLog("start stuck false")
}

func TestKeepAliveWaitsForARestartAfterACrash(t *testing.T) {
	t.Parallel()
	f := newFixture(t, true)
	f.start("crash")
	f.waitFor(Failed)
	f.write("one")
	f.Restart()
	f.waitFor(Running)
	f.expectLog("start crash false", "start one false")
}

func TestIsNotReadyWhenAnotherProgramHasThePort(t *testing.T) {
	t.Parallel()
	server := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { io.WriteString(w, "other") })}
	listener, _ := net.Listen("tcp", "127.0.0.1:0")
	go server.Serve(listener)
	defer server.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 700*time.Millisecond)
	defer cancel()
	_, port, _ := net.SplitHostPort(listener.Addr().String())
	if waitUntilReady(ctx, port, "mine") {
		t.Fatal("took the other program for the application")
	}
}

func TestHasExpired(t *testing.T) {
	now := time.UnixMilli(1000)
	for expiresAt, want := range map[any]bool{999.0: true, 1001.0: false, "x": true, nil: true} {
		if hasExpired(map[string]any{"expiresAt": expiresAt}, now) != want {
			t.Errorf("expiresAt %v: want %v", expiresAt, want)
		}
	}
}

func TestHasToken(t *testing.T) {
	if !hasToken(map[string]any{"token": "a"}, "a") {
		t.Fatal("refused the token")
	}
	for _, data := range []any{nil, "a", map[string]any{}, map[string]any{"token": "b"}, map[string]any{"token": 1.0}} {
		if hasToken(data, "a") {
			t.Fatalf("accepted %v", data)
		}
	}
	if hasToken(map[string]any{"token": ""}, "") {
		t.Fatal("accepted an empty token")
	}
}
