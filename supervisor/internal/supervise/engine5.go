package supervise

import (
	"context"
	"crypto/subtle"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"os"
	"path/filepath"
	"strconv"
	"time"

	engine5client "github.com/engine5mq/engine5/clients/go"
)

// restartDelay leaves time for the answers to Postral and to the browser.
const restartDelay = 500 * time.Millisecond

func restartSubject(runID string) string { return "postral/supervisor/" + runID + "/restart" }

// listenForRestart answers the restart requests of this run. Everything on the
// same Engine5 can send a request, so only the one with the token of this run
// counts. The tray icon works without Engine5.
func (s *Supervisor) listenForRestart(ctx context.Context, env environment, runID, token string) {
	if env.get("NX_MICROSERVICE_TYPE", "") != "ENGINE5" {
		return
	}
	options, err := s.engine5Options(env, runID)
	if err != nil {
		s.opts.Log("Restarting from the admin pages will not work, Engine5 settings: %v", err)
		return
	}
	client := engine5client.NewClient(options)
	client.Handle(restartSubject(runID), func(data any) any {
		if !hasToken(data, token) {
			s.opts.Log("Refused a restart request with a wrong token")
			return map[string]any{"accepted": false}
		}
		if hasExpired(data, time.Now()) {
			s.opts.Log("Ignored a restart request that arrived too late")
			return map[string]any{"accepted": false}
		}
		time.AfterFunc(restartDelay, func() {
			if ctx.Err() == nil {
				s.Restart()
			}
		})
		return map[string]any{"accepted": true}
	})
	last := "never connected"
	client.KeepConnected(ctx, func(err error) {
		text := ""
		if err != nil {
			text = err.Error()
		}
		if text == last {
			return // the same as at the attempt before
		}
		last = text
		if err != nil {
			s.opts.Log("Engine5 is not reachable, trying again: %v", err)
		} else {
			s.opts.Log("Listening for restart requests on Engine5")
		}
	})
}

func hasToken(data any, token string) bool {
	fields, _ := data.(map[string]any)
	given, _ := fields["token"].(string)
	return token != "" && subtle.ConstantTimeCompare([]byte(given), []byte(token)) == 1
}

// hasExpired uses the clock of the same computer on both sides.
func hasExpired(data any, now time.Time) bool {
	fields, _ := data.(map[string]any)
	expiresAt, _ := fields["expiresAt"].(float64)
	return float64(now.UnixMilli()) > expiresAt
}

// engine5Options uses the same variables and defaults as the client of UBS.
func (s *Supervisor) engine5Options(env environment, runID string) (engine5client.Options, error) {
	name := "postral-supervisor-" + runID
	options := engine5client.Options{
		Host:          env.get("E5_HOST", "localhost"),
		InstanceID:    name,
		InstanceGroup: name,
		AuthKey:       env.get("E5_AUTH_SECRET", ""),
	}
	port, err := strconv.Atoi(env.get("E5_PORT", "3535"))
	if err != nil {
		return options, errors.New("E5_PORT is not a number")
	}
	options.Port = port
	if env.get("E5_TLS_ENABLED", "") != "true" {
		return options, nil
	}
	path := func(name, fallback string) string {
		path := env.get(name, fallback)
		if !filepath.IsAbs(path) {
			path = filepath.Join(s.opts.Dir, path)
		}
		return path
	}
	certificate, err := tls.LoadX509KeyPair(path("E5_CERT_PATH", "certs/client.crt"), path("E5_KEY_PATH", "certs/client.key"))
	if err != nil {
		return options, err
	}
	authority, err := os.ReadFile(path("E5_CA_PATH", "certs/ca.crt"))
	if err != nil {
		return options, err
	}
	roots := x509.NewCertPool()
	if !roots.AppendCertsFromPEM(authority) {
		return options, errors.New("E5_CA_PATH has no certificate")
	}
	options.TLSConfig = &tls.Config{Certificates: []tls.Certificate{certificate}, RootCAs: roots}
	return options, nil
}
