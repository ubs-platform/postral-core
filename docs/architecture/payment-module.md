# Payment Module

## Ownership

- `apps/payment` contains the Nest application and runtime configuration, including the database connection, scheduler, and microservice client.
- `libs/payment-core-webservice` contains the payment, item, report, invoice, refund, and other payment-domain controllers, services, mappers, guards, utilities, and the `PaymentCoreWebserviceModule`.
- `libs/postral-entities` owns TypeORM entities. Add a new entity to both the `PaymentsEntities` array and the named exports in its entity index.
- `libs/payment-common` owns payment DTOs and status types.
- `PaymentCoreWebserviceModule.register(clientProvider)` imports the configured microservice client and registers its domain controllers/providers. The application supplies the client provider and owns root-level database and scheduler setup.

## Payment Channels

A channel handles these message patterns, using its channel ID in each path:

- `postral/payment-channel/{channelId}/init`
- `postral/payment-channel/{channelId}/fire`
- `postral/payment-channel/{channelId}/cancel`
- `postral/payment-channel/{channelId}/check`

The handlers return `PaymentChannelStatusDTO` with the operation identifiers, redirect URL, operation status, optional failure status, provider fee, and instant-fee flag. `EventSenderService` dispatches lifecycle calls to these patterns. `PaymentChannelOperation` stores the provider operation record, while a channel-specific entity stores provider state.

Initialization, status checks, and successful `fire` responses use the same
operation-record save path. A returned `providerFee` or `feeCutInstantly`
replaces the stored value (including explicit zero/false); omitted values
preserve the existing fee information. The iyzico adapter supplies the actual
`iyziCommissionRateAmount + iyziCommissionFee` after verified completion,
without estimating a commission percentage or fixed transaction charge.

Use `NonProductionGuard` for development-only endpoints. Administrative mutations use `JwtAuthGuard`, `RolesGuard`, and the `admin` or `postral-admin` roles.

### Who can access a payment

`PaymentAccessService` decides this for every `/payment/:id` endpoint; all of them require a session token except the two listed below.

- The customer (any user who can see the customer account) and Postral admins can view, start and cancel a payment.
- A seller with an item in the payment can view it, but gets only their own items.
- Everyone else gets 404.
- An open payment is confirmed only by the account that issues its invoice: the platform account for commission, the seller for earnings. The user needs `OWNER` or `EDIT` on that account; admins get no exception.
- `GET /payment-items` returns items of payments the user is the customer of, plus items the user sells. Internal callers use `findItemsByCriteria`, which is not limited.

Without a session: `GET /payment/operation/:operationId/return`, because the channel sends the browser there, and the `operation/stream` SSE, because `EventSource` cannot send a token. The stream therefore carries only a change signal; clients read the state from `operation/check`.

### Who can access a report

`ReportAccessService` decides this for `/report` and `/report-query`; all endpoints require a session token.

- Users see `SELLER` reports and queries of accounts they belong to. Everything else is 404, and `fetch-in-progress` leaves out reports the user cannot see.
- Creating, editing or deleting a query needs `OWNER` or `EDIT` on its account. An edit checks both the stored and the new account.
- Postral admins see everything. Platform reports, `admin=true` searches and `report/reconstruct` are for them only.
- A billed report cannot be reconstructed (409): the new report would be unbilled and its sales would be invoiced again.
- An account can have one daily `SELLER` and one daily `PLATFORM_SELLER` query per currency (409 otherwise). Billing sums every daily query, so a second one would invoice the same sales twice.

### Returning from a channel payment page

Clients send the absolute frontend URL to return to as
`PaymentCaptureInfoDTO.redirectUrl` in `POST /payment/:id/operation/start`.
Postral validates it, stores it as `PaymentChannelOperation.returnUrl`, and does
not forward it to the channel. The returned `PaymentChannelStatusDTO.redirectUrl`
is then an app-origin (or absolute) channel URL that already carries
`redirectUrl=/service/payment/api/payment/operation/<operation-record-id>/return`;
clients open it as-is. The public API path can be overridden with
`POSTRAL_PUBLIC_API_PATH` (default `/service/payment/api/`).

The channel sends the browser to that `GET` endpoint, which runs
`updatePaymentByOperationStatuses(paymentId, true)` and redirects (302) to the
stored URL with `paymentId`, `operationId`, and `status` query parameters. A
failed check still redirects with the last known status (typically `WAITING`);
the frontend must re-read the payment from Postral rather than trust `status`.
Requests without `redirectUrl` keep the legacy behaviour in which the client
appends its own return URL to the channel URL.

`AdminSettings.allowedReturnOrigins` (also settable in first-run setup, merged
into existing values on completion) lists origins such as
`https://app.example.com`. Outside `NODE_ENV=production` every http(s) origin is
accepted; in production the origin must be listed, and an empty list rejects
the start request. The URL is re-validated before the redirect.

`libs/integration-iyzico-webservice` is a sandbox-only Engine5 channel. It runs as the
separate application `apps/integration-iyzico` or inside the All In One.
It owns provider operations and item-transaction mappings without changing
`PaymentChannelOperation`. See its [setup and limitations](../../apps/integration-iyzico/README.md).
The only additional checkout context is server-populated `captureInfo.buyerIp`.

### Channel-independent refund preparation and settlements

Core calls `postral/payment-channel/{channelId}/prepare-refund` with original
purchase line IDs, nominal four-decimal amounts and completed capture context.
Each adapter owns provider eligibility, precision policy and provider amounts,
returning `{ plans: RefundChannelPlan[] }`. Amount-only adapters return
`{ plans: [] }` explicitly; missing handlers and errors are not silently ignored.
Core validates source ownership, unique lines, nominal allocations and amounts,
persists the plan array on the refund request and copies each plan onto its
reserved operation. `channelData` is opaque string metadata owned by the adapter;
core neither interprets it nor checks channel names. Existing single-plan JSON
remains readable. Deploy the RPC handlers and core together.

Refund payment items also persist `originalPaymentItemId`, the primary key of
the original purchase payment item (not its catalog `itemId`). Core sets it from
the validated refund request; it is not a payment-init input. Mappers expose it
to channels and payment readers. It is nullable for purchases and older refunds;
multiple partial refund items can refer to the same original item.
The iyzico adapter uses these identities to resolve its saved provider transaction
mapping and checks that item origins and nominal amounts match the saved plan.
Older refunds without these links continue using their persisted plan.
Nominal/provider amounts and policy snapshots remain in the plan.
Provision nullable varchar `PostralPaymentItem.originalPaymentItemId` before
deploying core when database schema synchronization is disabled.

The sandbox iyzico adapter supports one full-amount completed capture and owns
`IYZICO_REFUND_ROUNDING_MODE`: `ROUND` (half up),
`FLOOR` (intentionally upward/ceiling), `USE_FIRST_TWO` (truncate), `THROW`
(default/error). Unsupported values fail adapter startup. Nominal four-decimal amounts
stay unchanged. Nonzero differences require an active platform billing account
before refund creation. Successful provider lines return exact settlements;
core checks them against the saved plan and atomically posts balanced, tax-free
customer/platform ledger corrections while marking each line settled under an
operation lock. `roundingOperationId` protects these entries from nominal-ledger
regeneration. Platform and platform-flow reports include signed
`REFUND_ROUNDING_ADJUSTMENT` expenses; seller/tax/commission history is unchanged.

The adapter reserves capacity under the purchase-operation lock in its own
`iyzico_refund` table, with line states stored in JSON. It submits
`/payment/refund` per original `paymentTransactionId`, verifies response
signature and all correlation/amount fields, and never resends claimed lines
automatically. `check` returns persisted settlements; `fire` cannot move money
again. The existing core checker completes the nominal refund only after every
line has a verified settlement and its rounding correction has been posted.
Request approval remains distinct from actual refund completion.

Admin recovery UI, seller manual-completion buttons and paid-after-cancel
reversal are deferred. See the [refund design](./iyzico-refund-plan.md) and
[adapter setup/runbook](../../apps/integration-iyzico/README.md).

## Persistence and Numeric Fields

Use the entity helpers in `libs/postral-entities/src/entity/base.ts`: `MoneyDbField` stores `decimal(19,4)` using the Big.js transformer; `BigintDbField` guards safe integer conversion. Follow the established mapper and service patterns for CRUD behavior.

### Payment notes

Payment initialization accepts an optional plain-text `note` on the payment and
on each item in `items`. Both fields are limited to 10,000 characters, persisted
as nullable varchar columns, and returned by payment/item DTO mappers and the
`postral/payment-completed` event. They are generic purchase metadata; Postral
does not interpret them or apply feature-specific behavior. Notes are not
encrypted and are deliberately removed from payment-channel initialization
payloads, including refund initialization, so they are not sent to providers.
When schema synchronization is disabled, add the nullable `note` columns to
`payment` and `postral_payment_item` before rollout.

### Catalog item details

Items have `isPhysical` (boolean, default `false`) and nullable
`metaEntityGroup`, `metaEntityName`, `metaEntityId` references to a catalog owned
by another application. The meta triple has a non-unique composite index:
multiple items/sellers may share the same specification. It does not replace
`entityGroup` / `entityName` / `entityId` or resolve payment item identity.
Item create/edit/read supports these fields; omitted fields on edit preserve
existing values, and `null` clears a meta reference. Item and payment-item search
accept independent exact meta filters and `isPhysical=true|false`.

Calculation copies all four fields from the server-side catalog into persisted
payment items. DTO mapping and refunds retain that historical snapshot rather
than reading current catalog metadata. Existing rows default to virtual; no
historical physical classification is inferred. Before rollout without schema
synchronization, add `isPhysical` (NOT NULL, default false) and the three nullable
varchar meta columns to `item` and `postral_payment_item`, plus the non-unique
meta index on `item`. Rebuild/patch shared libraries into frontend consumers.

## Experimental External Sales

`POST /payment/external-platform` records an already-settled external sale; it
does not initiate payment-channel collection. `ExternalPlatformPaymentService`
requires JWT authentication, write access to every seller account, active
commercial sellers with default addresses, and an active external platform.
Customer accounts are real `isExternal` records without seller ownership;
billing addresses are also resolved/created without seller ownership.
Normal account CRUD authorization is unchanged.

The platform row is locked while resolving customer/address records and saving
the purchase in one transaction. Repeated platform/order references return 409.
The shared completion flow produces seller orders, account transactions, reports
and events after commit. A completion failure returns an explicit error with the
saved payment ID, requiring administrator reconciliation rather than resubmission.
The seller frontend labels this feature as under construction.
External refunds are explicitly rejected before request creation or channel
operations; payment and seller-order details explain that refunds must be
processed on the external platform. Normal Postral refunds are unchanged.

Focused tests (Node 24.9+ is needed for Nest 12 ESM dependencies in the current
Jest runner; the payment build supplies type validation):

```bash
npm run build -- payment
node --experimental-vm-modules node_modules/jest/bin/jest.js --runInBand \
  --runTestsByPath \
  libs/payment-core-webservice/src/service/external-platform-payment.service.spec.ts \
  libs/payment-core-webservice/src/service/external-customer-resolution.spec.ts \
  libs/payment-core-webservice/src/service/external-platform-refund.spec.ts \
  --transform='{"^.+\\.(t|j)s$":["ts-jest",{"tsconfig":{"isolatedModules":true}}]}'
```

## Seller report charts

`GET /report/seller-series` requires JWT and read access to an active, non-external
commercial account. Filters are `accountId`, `currency`, `dateGrouping`
(`DAILY`, `MONTHLY`, `YEARLY`), `reportSize`, optional `queryId`, and optional
`skipUnavailableReports` (`true`/`false`, default `false`). When enabled, missing
periods are omitted within the selected calendar range; the range is not extended
to find older reports. Existing zero-amount reports remain included. Shared
`SELLER_REPORT_SIZES` defines allowed calendar-period counts, including the
current incomplete period. Calendar labels use the same server-local rules as
digestion; deployments must keep that timezone consistent.

Only existing, non-archived `SELLER` reports of the exact grouping, query, and
currency are returned. No daily-to-monthly aggregation, currency conversion,
or report creation/backfill occurs. Multiple matching query sources are returned
for explicit selection; no source is silently chosen. Missing periods have
`report: null`, not zero amounts. Pending and failed digestion flags describe
relations belonging to the returned reports, not payments not yet queued.
The endpoint is registered before the parameterized report-detail route.

## Platform sales and ID-less report items

Full report detail includes `platforms: ReportPlatformDTO[]`. Digestion maintains
`report_platform` rows for SELLER and PLATFORM_FLOW reports only. SELLER rows use
only that seller's items; PLATFORM_FLOW rows aggregate all sellers. Each report
already fixes the currency and period, so no cross-currency aggregation occurs.
`platformKey` is the external platform's `code`, or the shared `POSTRAL_INSTANCE`
constant for native Postral payments. External IDs and names are captured on the
row. Missing external platforms, empty codes, the reserved `POSTRAL_INSTANCE`
external code, and conflicting sources are errors, never native-payment fallbacks.
External platform codes should remain stable once used for reporting.

`purchaseCount` counts purchase payments with at least one matching item, not item
rows or quantities. Refund payments increment `refundCount` without decrementing
purchase counts. `soldQuantity` and `refundedQuantity` preserve four-decimal
quantities. Sale/refund amounts include tax; `netSaleAmount` subtracts refunds and
`netRevenue` additionally subtracts net tax, **before** commissions and other
expenses. Existing report/expense/commission formulas are unchanged. PLATFORM
and PLATFORM_SELLER remain Postral commission-income reports and skip external
payments, including provider-fee processing.

### Commission expense ownership

In SELLER and PLATFORM_FLOW expense breakdowns, `PLATFORM_COMISSION_TOTAL` and
`ITEM_CLASS_COMISSION:{itemClass}` contain native Postral commissions only.
External commissions use `EXTERNAL_PLATFORM_COMISSION:{encodedPlatformCode}` and
`EXTERNAL_ITEM_CLASS_COMISSION:{encodedPlatformCode}:{encodedItemClass}`.
Dynamic external key segments are URI-encoded to avoid delimiter collisions;
clients decode them for display. External totals have display weight 2, class
details weight 3. `REPORT_TOTAL` still includes both commission sources exactly
once, plus the existing other expenses; do not sum totals and class-detail rows.
Refund digestion subtracts from the corresponding source and the overall total.
This does not enable external refunds, which remain blocked at payment entry.

No additional schema change is needed for this expense split. Reconstruct old
reports to separate previously mixed commission aggregates; existing totals
cannot identify their historical source by themselves. Postral commission
billing already reads PLATFORM_SELLER reports (not expense totals) and continues
to skip external platform commissions.

Report items with a nonblank catalog `itemId` retain their existing keys.
Otherwise, identity uses the trimmed, whitespace-collapsed, lowercase payment
item name and the existing variation; null/missing fallback variations equal the
empty string. A SHA-256 digest of this tuple bounds the key and avoids delimiter
collisions. This is separate from the display name, and the `:no-id:` key namespace
cannot collide with catalog-ID keys. `identifiedByName` exposes the fallback to
clients, which display `(no id)`. Matching names intentionally merge within the
same report/account/variation even if they came from different external sources.
The unique constraint is now `(reportId, accountId, reportItemKey)`, not the
nullable/empty catalog ID. Items without either an ID or a name are rejected.

### Rollout and historical reports

The app's schema synchronization adds `report_platform`, the `identifiedByName`
column and the report-item unique constraint. Installations with synchronization
disabled must apply these changes before starting the new backend. Back up and
check existing report-item keys for duplicates within each report/account before
adding the unique constraint; reconcile duplicates rather than dropping data.
Do not run old and new digestion workers concurrently during rollout.
Patch shared libraries into the frontend after building the backend contracts.

Existing aggregate rows cannot recover products previously merged under an empty
ID. Reconstruct affected reports from their payment relations using the existing
report action. Reconstruction archives the old report and fills a new report;
it does not rewrite archived aggregates. Platform breakdowns similarly include
only newly digested payments until reconstruction; old reports must not be
presented as having a complete historical platform breakdown.

Focused tests (same Node/Jest requirements as external sales):

```bash
node --experimental-vm-modules node_modules/jest/bin/jest.js --runInBand \
  --runTestsByPath \
  libs/postral-entities/src/entity/report-item.entity.spec.ts \
  libs/payment-core-webservice/src/service/report-sales-breakdown.service.spec.ts \
  libs/payment-core-webservice/src/mapper/report-platform-mapper.spec.ts \
  --transform='{"^.+\\.(t|j)s$":["ts-jest",{"tsconfig":{"isolatedModules":true}}]}'
```

## Deferred Work

- [External-platform payment snapshot-only customer plan](./external-platform-payment-snapshot-plan.md):
  proposed removal of real external customer account/address creation, including
  persistence, completion, refund policy, and consumer compatibility work. Not yet
  implemented.
