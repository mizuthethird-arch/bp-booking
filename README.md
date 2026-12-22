# bp-booking

The booking service of Bar Praza. It owns the table QR codes and, later, the reservations and the waitlist.

## Run the checks

```sh
pnpm install
pnpm lint && pnpm typecheck && pnpm format:check && pnpm test:ci
```

The contract is `openapi/booking.yaml` in `@barpraza/contracts`.
