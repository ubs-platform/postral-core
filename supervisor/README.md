# Postral Supervisor

Starts an installed Postral (`node main.js`) with the values of `postral.env`, starts it again on request, and shows it in the tray of the desktop. Written in Go, without cgo, for Linux and Windows.

## Use

Put the program beside `main.js` and `postral.env` and start it. Without `postral.env`, but with `postral.env.example`, it creates the file with new secrets, opens it to be filled in, and ends. Node.js has to be installed, or `node` / `node.exe` has to be in the same folder.

| Option | Default |
|---|---|
| `-app` | `main.js` beside the program |
| `-env` | `POSTRAL_ENV_FILE`, or `postral.env` beside `main.js` |
| `-node` | `node` beside the program, then the one in `PATH` |
| `-engine5` | `engine5` beside the program |
| `-no-tray` | off; the icon is also left out when there is no desktop |

- **With the icon**, a crash leaves the icon with a red dot, and Postral can be started again from its menu. The output goes to `postral.log` beside `postral.env` (10 MB, and one older part).
- **Without the icon**, a crash ends the supervisor with the same exit code, for a service manager. The output goes to the standard output, on Windows to `postral.log`.
- A double click on Windows, or a click on Linux, opens the user interface in the default browser. This needs `POSTRAL_ALL_IN_ONE=true`.
- GNOME shows tray icons only with an extension such as AppIndicator.
- Only one supervisor runs for an environment file. Starting it once more opens the user interface.
- Relative paths in `postral.env` start at the folder of that file.
- "Quit Postral" stops Postral too.

## Its own Engine5

With `POSTRAL_OWN_ENGINE5=true` in `postral.env` the supervisor runs the Engine5 beside it before Postral, starts it again if it crashes, and closes it after Postral. It listens only on `127.0.0.1`, on a free port and with a secret that are new for every start, so the `E5_*` values of the file are not used. Other programs cannot use this Engine5; for that, set the variable to `false` and run one separately.

## How it talks to Postral

| | Way |
|---|---|
| Ready | The supervisor asks `GET /api/installation/run` until it returns the ID of this run |
| Stop | The supervisor closes the standard input of Postral. Nothing is ever written to it |
| Restart | Postral sends the Engine5 request `postral/supervisor/<run ID>/restart` with `{ "token": "…", "expiresAt": <ms> }` and gets `{ "accepted": true }` |

The ID and the token are random for every start and are passed as `POSTRAL_SUPERVISED_*` variables. Without the token other clients of the same Engine5 cannot restart Postral. When Engine5 is down, the admin page shows an error and the tray menu still works.

The environment file is read exactly as `parseEnv` of Node does; a test compares the two. What happens to the file when a restart fails is described in `docs/architecture/core-all-in-one-plan.md`.

## Development

```bash
go test ./...
./build.sh      # dist/postral-supervisor and dist/postral-supervisor.exe
```

The Engine5 client comes from `clients/go` of the Engine5 repository, which has to be checked out as `engine5go` beside this repository (`replace` in `go.mod`). Before building anywhere else, tag it there as `clients/go/v0.1.0`, require that version here and remove the `replace`.
