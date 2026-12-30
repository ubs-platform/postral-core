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
| UI proxy, Docker Compose file and installer for the All In One | Next |

social, superlama, greenhat and ip-blocker are not part of the All In One.

## UBS Modules in the Payment App

`POSTRAL_ALL_IN_ONE=true` makes the payment app load users, notify, feedback, files and cscd (`apps/payment/src/all-in-one.ts`). Without it nothing of them is loaded and the app works with separate UBS processes as before.

- Do not enable it while a separate UBS instance runs on the same Engine5: both would answer the same messages.
- The UBS services use the `POSTRAL_DB_*` connection; `UBS_DB_DRIVER` is set from `POSTRAL_DB_DRIVER`. Their tables have the `ubs_` prefix. Data of an existing Mongo installation is not copied.
- Their other variables are the ones of UBS: `UBS_USERS_INITIAL_*`, `U_USERS_*`, `UNOTIFY_*`.
- All paths are directly under `/api`, for example `/api/auth` and `/api/file`. The UI proxy (`infrastructure/config/postral-ui.conf`) must send the UBS paths to the payment app and needs a `client_max_body_size` above 30 MB for `/api/file`.
- Services still talk over Engine5, also inside the process. An ownership is therefore stored shortly after its account is created, as with separate processes.
- **MySQL does not work yet.** The UBS tables support it, but Postral's own entities have `mediumtext` columns with a default value (`account_payment_transaction`, `report_query`, `seller_payment_order`), which MySQL 8 refuses.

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
