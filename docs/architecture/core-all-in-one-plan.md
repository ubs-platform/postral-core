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
| users: ownerships, groups and invitations | Next. Still in Mongo. They need their own tables; atomic operations must stay atomic |
| Import the UBS webservice modules in the payment app | After users, because the others authenticate through it |

social, superlama, greenhat and ip-blocker are not part of the All In One.

## Importing UBS Modules in the Payment App

- Set `UBS_DB_DRIVER=mariadb` (or `mysql`) and add `autoLoadEntities: true` to the existing TypeORM connection. UBS tables have the `ubs_` prefix.
- Do not enable the modules while a separate UBS instance runs on the same Engine5: both would answer the same messages.
- `notify-webservice` needs `@nestjs-modules/mailer`, `nodemailer` and `handlebars` as dependencies of Postral.
- `users-webservice` keeps ownerships in Mongo until their step is done, so until then it also needs a Mongoose connection.
- `files-webservice` needs `sharp`, and `main.ts` must register `@fastify/multipart`. Without a `limits.fileSize` (30 MB in the UBS applications) it rejects uploads over 1 MB. Proxies in front need a matching `client_max_body_size`, whose nginx default is 1 MB.
- The UI proxy (`infrastructure/config/postral-ui.conf`) must send the UBS paths to the payment app.

## Before the First Release

- **E-mail templates.** A new database has no templates or global variables, so no mail is sent until an admin creates them. The All In One needs default ones.
- **Country data.** cscd downloads its data (about 60 MB) from GitHub at the first start and retries only at the next start. Installations without internet access need a bundled copy. Idea, on hold: keep a copy of the JSON in our repository and read it from there, also for the Docker builds.
- **Migrations.** Tables are created with `synchronize: true`, in Postral and in UBS. An update that changes a column can drop it with its data, so installations of customers need TypeORM migrations instead. Deferred on 2026-12-30.
