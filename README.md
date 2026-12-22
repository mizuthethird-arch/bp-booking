# bp-booking

The booking service of Bar Praza. It owns the table QR codes and, later, the reservations and the waitlist.

## Table QR codes

- `POST /api/v1/tables/{id}/qr` creates the code of a table. The one before stops working at once.
- `GET /api/v1/qr/{token}` tells a guest which table a code belongs to.
- `GET /internal/qr/{token}` tells bp-ordering the same, with a `qr.resolve` service token.

Only the SHA-256 of a token is stored, so a lost code cannot be printed again: create a new one.

## Run the checks

```sh
pnpm install
pnpm lint && pnpm typecheck && pnpm format:check && pnpm test:ci
```

The contract is `openapi/booking.yaml` in `@barpraza/contracts`.
