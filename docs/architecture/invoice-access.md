# Invoice and Seller Order Access

All `/invoice` and `/seller-payment-order` endpoints need a session token or an API key (`@ApiKeyAccess`, see `docs/architecture/api-keys.md` in the repository that owns `@ubs-platform/*`). `DELETE` accepts only a session token.

| Scope | Endpoints |
|---|---|
| `postral.seller-order:read` | `GET /seller-payment-order`, `/_search`, `/:id` |
| `postral.invoice:read` | `GET /`, `GET /_search`, `GET /:id`, `GET /:id/ubl` |
| `postral.invoice:write` | `POST /`, `POST /from-transaction/:sellerPaymentOrderId`, `PUT /:id`, `PUT /:id/extra-notes` |
| `postral.invoice:finalize` | `PUT /:id/finalize` |
| `file.postral_invoice:write` | `PUT /api/file/POSTRAL_INVOICE/:invoiceId` in the files service |

Finalizing cannot be undone, so it has its own scope.

## Access

- Changes require `OWNER` or `EDIT` on the seller account. A service account gets this by being invited to the group that owns the account.
- Sellers read all invoices of their accounts; customers read only finalized ones; `ADMIN` reads all through `GET /` and `GET /:id`.
- Seller orders are visible to users with `OWNER`, `EDIT` or `VIEW` on the seller account. `admin=true` is accepted only from `ADMIN`; requested `targetAccountIds` are reduced to the accounts the user can see.
- An invoice without a seller snapshot cannot be changed, because its owner is unknown.
- `POST /` takes the parties from the order, never from the request body.

## One invoice per order

Creating and finalizing lock the seller payment order row, so concurrent requests cannot produce duplicates.

- `from-transaction` returns the existing draft when there is one, so it is safe to retry. `POST /` answers 409 instead, because its fields would be lost.
- Once an order has a finalized invoice, creating or finalizing another answers 409. Finalizing the same invoice again returns it unchanged.
- The `postral/invoice-updated` event and webhooks are sent after the commit.

Do not use `null` in TypeORM `where` objects to match nothing: it is ignored and matches everything. Use `In([])`.
