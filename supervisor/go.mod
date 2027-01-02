module github.com/ubs-platform/postral-core/supervisor

go 1.26.0

// Until clients/go is tagged in the Engine5 repository, which has to be
// checked out beside postral-core.
replace github.com/engine5mq/engine5/clients/go => ../../engine5go/clients/go

require (
	fyne.io/systray v1.12.3
	github.com/engine5mq/engine5/clients/go v0.0.0-00010101000000-000000000000
	golang.org/x/sys v0.51.0
)

require (
	github.com/godbus/dbus/v5 v5.1.0 // indirect
	github.com/google/uuid v1.6.0 // indirect
	github.com/shamaton/msgpack v1.2.1 // indirect
)
