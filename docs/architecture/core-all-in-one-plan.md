# Postral Core All In One Plan

One application process that contains Postral payment and the UBS services it needs, storing everything in MariaDB. It replaces the separate UBS and Postral processes and removes Mongo. MariaDB and Engine5 stay external and are installed separately or by the setup.

Work happens on the `feature/core-all-in-one` branch of `ubs-mona-mr`, `postral-core` and `lotus-web`.

## Steps

| Step | Status |
|---|---|
| Database selection and TypeORM base in UBS (`crud-base-typeorm`) | Done |
| feedback | Done |
| notify | Done |
| cscd | |
| files | Set `files-webservice` to `PEER`, it is not published now. `LONGBLOB`; check `max_allowed_packet` |
| users | Replace the `libs/users-common/...` import paths in `users-webservice`: they break the published package. Add the missing `tsconfig.lib-publish.json` of `users-entity-mongo`, without which it is not embedded. Ownership and group capabilities need their own tables; atomic operations must stay atomic |
| Import the UBS webservice modules in the payment app | After users, because the others authenticate through it |

social, superlama, greenhat and ip-blocker are not part of the All In One.

## Importing UBS Modules in the Payment App

- Set `UBS_DB_DRIVER=mariadb` (or `mysql`) and add `autoLoadEntities: true` to the existing TypeORM connection. UBS tables have the `ubs_` prefix.
- Do not enable the modules while a separate UBS instance runs on the same Engine5: both would answer the same messages.
- `notify-webservice` needs `@nestjs-modules/mailer`, `nodemailer` and `handlebars` as dependencies of Postral.
- The UI proxy (`infrastructure/config/postral-ui.conf`) must send the UBS paths to the payment app.

## Before the First Release

- **E-mail templates.** A new database has no templates or global variables, so no mail is sent until an admin creates them. The All In One needs default ones.
- **Migrations.** Tables are created with `synchronize: true`, in Postral and in UBS. An update that changes a column can drop it with its data, so installations of customers need TypeORM migrations instead. Deferred on 2026-12-30.
