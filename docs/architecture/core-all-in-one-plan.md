# Postral Core All In One Plan

One application process that contains Postral payment and the UBS services it needs, storing everything in MariaDB. It replaces the separate UBS and Postral processes and removes Mongo. MariaDB and Engine5 stay external and are installed separately or by the setup.

Work happens on the `feature/core-all-in-one` branch of `ubs-mona-mr`, `postral-core` and `lotus-web`.

## Steps

| Step | Status |
|---|---|
| Database selection and TypeORM base in UBS (`crud-base-typeorm`) | Done |
| feedback | Done |
| notify | Done |
| cscd | Done |
| files | Done, content is stored in 1 MB pieces |
| users: accounts, sessions, registration, external sign-in, API keys | Done |
| users: ownerships, groups and invitations | Done |
| Import the UBS webservice modules in the payment app | Done, off by default |
| Environment file, editing it in the admin pages and restarting | Done |
| Serving the user interface without a proxy | Done |
| iyzico as a webservice library inside the payment app | Done, sandbox only |
| Supervisor in Go with a tray icon (`supervisor/`) | Done; the tray is not tested on Windows yet |
| Portable package for Linux and Windows with Node.js, the modules and Engine5 | Done; Windows tested only with Wine |
| Own window instead of the browser, Windows service | Next |
| Docker Compose file for the All In One | Next |
| Setup wizard, shown by the supervisor in the browser or in that window. Asks whether MariaDB is installed or installs one for Postral | Later |

social, superlama, greenhat and ip-blocker are not part of the All In One.

## UBS Modules in the Payment App

`POSTRAL_ALL_IN_ONE=true` makes the payment app load users, notify, feedback, files and cscd (`apps/payment/src/all-in-one.ts`). Without it nothing of them is loaded and the app works with separate UBS processes as before.

- Do not enable it while a separate UBS instance runs on the same Engine5: both would answer the same messages.
- The UBS services use the `POSTRAL_DB_*` connection; `UBS_DB_DRIVER` is set from `POSTRAL_DB_DRIVER`. Their tables have the `ubs_` prefix. Data of an existing Mongo installation is not copied.
- Their other variables are the ones of UBS: `UBS_USERS_INITIAL_*`, `U_USERS_*`, `UNOTIFY_*`.
- All paths are directly under `/api`, for example `/api/auth` and `/api/file`. The UI proxy (`infrastructure/config/postral-ui.conf`) must send the UBS paths to the payment app and needs a `client_max_body_size` above 30 MB for `/api/file`.
- Services still talk over Engine5, also inside the process. An ownership is therefore stored shortly after its account is created, as with separate processes.
- **MySQL does not work yet.** The UBS tables support it, but Postral's own entities have `mediumtext` columns with a default value (`account_payment_transaction`, `report_query`, `seller_payment_order`), which MySQL 8 refuses.

### Environment file of an installation

An installed application reads `postral.env` beside `main.js`, or the file that `POSTRAL_ENV_FILE` names. `apps/payment/postral.env.example` is a template. Without such a file, as in Docker and in development, nothing below applies and the application runs as a single process.

- The Postral Supervisor (`supervisor/`, see its `README.md`) starts `node main.js` with the values of the file, which win over the variables of the system. `node main.js` started by hand uses the file too, but cannot restart itself, so the admin page is hidden.
- An `ADMIN` can change the variables listed in `environment-variables.ts` and restart, under `/api/environment-settings`. `POSTRAL_ADMIN` cannot: whoever sets the database or the token secret can become any user. Secrets are never returned. Other variables are changed in the file by hand; the reasons are in that list.
- After every successful start the file is copied to `postral.env.last-good`. When a restart requested in the admin pages fails, or is not ready within two minutes, that copy is restored, the failed file is kept as `postral.env.failed`, and the page says so. An unreachable Engine5 takes the full two minutes, an unreachable database about 30 seconds.
- A crash at any other time ends the supervisor with the same exit code. Starting again after that is the job of the service manager. With a tray icon the supervisor stays and offers the restart there.
- All three files contain secrets and are created with mode 600 (an existing file keeps its mode). The process needs write permission for the folder.
- To try it in development, set `POSTRAL_ENV_FILE`: every build empties `dist`, including a file placed there.

### Trying an installation

`npm run build:dist-postral` builds the backend, the user interface and the supervisor into `dist_postral/`, laid out as an installation. It needs `lotus-web` and `engine5go` beside this repository. `--skip-ui` and `--skip-backend` keep the last build of that part.

- `postral.env` is created from the template with random secrets at the first build and is never replaced. Fill in the database password and the first administrator.
- Then start `dist_postral/postral-supervisor`. With `POSTRAL_OWN_ENGINE5=true` it has its own Engine5. Without it, do not start it while a separate UBS uses the same Engine5.
- The modules come from `node_modules` of this repository, so this folder cannot be copied to another computer. The package below can.

### Portable package

`npm run package:postral` builds `dist_postral` and makes `dist_packages/postral-linux-x64.tar.gz` and `postral-win-x64.zip` (`tools/package-postral.js`). They need only MariaDB. Engine5 is included and run by the supervisor, unless `POSTRAL_OWN_ENGINE5` is not `true`.

- The modules are the ones `main.js` needs, copied from `node_modules` because some UBS packages are not on npm. UBS packages do not declare everything they import, so their code is searched too. A module that is loaded by name at run time has to be added to `HIDDEN_MODULES`.
- Node.js and the modules with programs for the other system are downloaded and checked against checksums. Updating Node.js means changing the version and both checksums in that file.
- `postral.env` of `dist_postral` is never packed. At the first start the supervisor creates one from the template with secrets of its own, opens it and ends.
- Test a package in a folder outside this repository: inside it, Node.js finds missing modules in `node_modules` here.

### User interface

The All In One serves the built user interface itself when `public/index.html` exists beside `main.js`, or in the folder `POSTRAL_UI_DIRECTORY` names (`apps/payment/src/installation/user-interface.ts`). No nginx is needed then. Without the folder nothing changes.

- Build and copy it from `lotus-web` with `npm run build:postral:aio`. The default target is `apps/payment/public`, which git ignores. An installation package has to copy that folder beside `main.js`; the build does not, because it empties `dist`.
- To try it in development, set `POSTRAL_UI_DIRECTORY` to the absolute path of `apps/payment/public` and open the port of the payment app.
- The browser calls `/api/users/...` or `/service/payment/api/...`; these prefixes are removed as `postral-ui.conf` does. A new prefix needs an entry in `PREFIXES`.
- Files are read once at the start, so restart after copying a new build.

### iyzico

The channel lives in `libs/integration-iyzico-webservice`. `apps/integration-iyzico` runs it as a separate process, as before; the All In One runs it inside the payment app when `IYZIPAY_API_KEY` is set (`usesIyzico()` in `all-in-one.ts`).

- It also needs `IYZIPAY_SECRET_KEY` and `IYZICO_PUBLIC_BASE_URL`, which is the address of the user interface followed by `/service/payment/api/iyzico/`. With a key but without these the application does not start.
- **It supports only the iyzico sandbox and is off when `NODE_ENV=production`**; a warning says so. Live payments need that support first. Until then its settings are not on the installation settings page.
- Do not run the separate process on the same Engine5 at the same time: both would answer the same messages.
- Its tables are created in the database of the payment app. Operations stored by a separate process in another database are not copied, so payments made there cannot be refunded here.

### UBS packages

`notify-webservice`, `files-webservice` and `crud-base-typeorm` are not on npm yet, and the published versions of the others have no SQL support. The five `*-webservice` packages are therefore missing from `package.json`: `npm install` would fail. Until UBS is published, run this in `ubs-mona-mr` after every `npm install` here, otherwise the payment app does not compile:

```bash
npm run xr patch-libs ../postral-core/node_modules
```

After publishing, add the five packages with the new version. The Docker build needs that too, because it installs from npm.

## Before the First Release

- **E-mail templates.** A new database has no templates or global variables, so no mail is sent until an admin creates them. The All In One needs default ones.
- **Country data.** cscd downloads its data (about 60 MB) from GitHub at the first start and retries only at the next start. Installations without internet access need a bundled copy. Idea, on hold: keep a copy of the JSON in our repository and read it from there, also for the Docker builds.
- **Migrations.** Tables are created with `synchronize: true`, in Postral and in UBS. An update that changes a column can drop it with its data, so installations of customers need TypeORM migrations instead. Deferred on 2026-12-30.
