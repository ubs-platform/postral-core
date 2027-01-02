package tray

import "github.com/ubs-platform/postral-core/supervisor/internal/supervise"

type texts struct {
	open, restart, logs, quit string
	states                    map[supervise.State]string
}

func textsFor(language string) texts {
	if language == "tr" {
		return texts{
			open: "Postral'ı aç", restart: "Yeniden başlat", logs: "Günlükleri aç", quit: "Postral'ı kapat",
			states: map[supervise.State]string{
				supervise.Starting: "Postral başlatılıyor", supervise.Running: "Postral çalışıyor",
				supervise.Stopping: "Postral durduruluyor", supervise.Failed: "Postral çalışmıyor, günlüklere bakın",
			},
		}
	}
	return texts{
		open: "Open Postral", restart: "Restart", logs: "Open logs", quit: "Quit Postral",
		states: map[supervise.State]string{
			supervise.Starting: "Postral is starting", supervise.Running: "Postral is running",
			supervise.Stopping: "Postral is stopping", supervise.Failed: "Postral is not running, see the logs",
		},
	}
}
