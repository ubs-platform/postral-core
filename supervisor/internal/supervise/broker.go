package supervise

import (
	"context"
	"errors"
	"net"
	"os"
	"os/exec"
	"strconv"
	"time"
)

// ownBrokerVariable makes the supervisor run the Engine5 of the package.
const ownBrokerVariable = "POSTRAL_OWN_ENGINE5"

// Everybody with the secret is Postral itself, so there is no limit.
const brokerPermissions = `{"default":{"can_publish":true,"can_subscribe":true,"can_request":true,"allowed_subjects":["*"],"rate_limit":-1}}`

// broker is an Engine5 that only this computer can reach. Its port and secret
// are new for every run, so nothing has to be configured and it cannot collide
// with another Engine5.
type broker struct {
	port   string
	secret string
	stop   func()
}

// variables tell the application how to reach it, whatever the file says.
func (b *broker) variables() map[string]string {
	return map[string]string{
		"NX_MICROSERVICE_TYPE": "ENGINE5",
		"E5_HOST":              "127.0.0.1",
		"E5_PORT":              b.port,
		"E5_AUTH_SECRET":       b.secret,
		"E5_TLS_ENABLED":       "false",
	}
}

// startBroker returns when Engine5 accepts connections. It is started again
// if it crashes, until stop is called.
func (s *Supervisor) startBroker(ctx context.Context) (*broker, error) {
	if s.opts.Engine5 == "" {
		return nil, errors.New(ownBrokerVariable + " is true, but there is no Engine5 beside the supervisor")
	}
	free, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return nil, err
	}
	b := &broker{port: strconv.Itoa(free.Addr().(*net.TCPAddr).Port), secret: randomText()}
	free.Close()

	// Not ctx: Engine5 has to stay until the application has closed.
	running, cancel := context.WithCancel(context.Background())
	ended := make(chan struct{})
	b.stop = func() { cancel(); <-ended }
	go func() {
		defer close(ended)
		for {
			err := s.runBroker(running, b)
			if running.Err() != nil {
				return
			}
			s.opts.Log("Engine5 has ended, starting it again: %v", err)
			select {
			case <-time.After(time.Second):
			case <-running.Done():
				return
			}
		}
	}()

	deadline := time.Now().Add(10 * time.Second)
	for {
		conn, err := net.DialTimeout("tcp", "127.0.0.1:"+b.port, time.Second)
		if err == nil {
			conn.Close()
			s.opts.Log("Engine5 is running on port %s", b.port)
			return b, nil
		}
		if ctx.Err() != nil || time.Now().After(deadline) {
			b.stop()
			return nil, errors.New("Engine5 did not start")
		}
		time.Sleep(50 * time.Millisecond)
	}
}

func (s *Supervisor) runBroker(ctx context.Context, b *broker) error {
	cmd := exec.Command(s.opts.Engine5)
	cmd.Dir = s.opts.Dir
	cmd.Stdout, cmd.Stderr = s.opts.Output, s.opts.Output
	cmd.WaitDelay = 5 * time.Second
	hideWindow(cmd)
	cmd.Env = append(os.Environ(),
		"LISTEN_HOST=127.0.0.1", "E5_PORT="+b.port, "ENABLE_TLS=false",
		"REQUIRE_AUTH=true", "AUTH_SECRET="+b.secret, "CLIENT_PERMISSIONS="+brokerPermissions,
		"EXIT_WITH_STDIN=true", "E5_LOG_LEVEL=WARN", "E5_EXHAUST_ENABLE=false",
	)
	// As with the application: its end also tells that the supervisor is gone.
	alive, err := cmd.StdinPipe()
	if err != nil {
		return err
	}
	if err := cmd.Start(); err != nil {
		return err
	}
	ended := make(chan error, 1)
	go func() { ended <- cmd.Wait() }()
	select {
	case err := <-ended:
		return err
	case <-ctx.Done():
	}
	_ = alive.Close()
	select {
	case err = <-ended:
	case <-time.After(3 * time.Second):
		_ = cmd.Process.Kill()
		err = <-ended
	}
	return err
}
