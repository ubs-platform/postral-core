//go:build !windows

package supervise

import "os/exec"

func hideWindow(*exec.Cmd) {}
