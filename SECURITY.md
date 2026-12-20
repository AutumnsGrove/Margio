# Security

Inky Letters is a private, single-user notebook. It runs on one machine on a Tailscale tailnet and holds the
operator's own notes — the most personal data on the box. This file says how to report a problem and what
the security model actually is, so a report lands in the right place.

## Reporting

**Do not open a public issue for a vulnerability.** This repository is public. Report privately through
GitHub's [private vulnerability reporting](../../security/advisories/new), which goes only to the maintainer.

Please include what you did, what happened, what you expected, and the smallest input that reproduces it. If
the report involves a key or a real note, do not paste it: describe the shape of it instead, and say that you
have one.

There is no bounty. This is one person's notebook, and a clear report is thanks enough.

## The model, in one paragraph

There are no accounts and no passwords. The boundary is the tailnet: the service listens on `127.0.0.1:8901`
and `tailscale serve` is the only way in, so "can reach the port" is the whole authorisation story. Because
that boundary is a network rather than a login, the code refuses requests whose `Host` header is not the
tailnet name or loopback, and refuses state-changing requests and WebSocket upgrades whose `Origin` does not
match. Both checks exist together because a DNS-rebinding attack makes the two headers agree with each other
and disagree with their real origin. The plan is to enforce the `Tailscale-User-Login` header that
`tailscale serve` adds on every route except `/healthz` (notes are sensitive; the decision lands at stage 1).

The worst asset is the note content itself, which is the operator's own words and must never appear in a log,
a fixture, a screenshot, a test or CI output. If the AI slice lands, the next worst asset is the provider key
in `~/ink/.env` (mode 0600, never in the repo, never in a log or an error body).

## What is a vulnerability here

- Reading or modifying a note, or the key, through any request that does not come from the operator's own
  tailnet device.
- Getting note content to a service the plan did not name.
- Making a request that is accepted with a hostile `Origin` or `Host`.
- Losing or silently overwriting a note's content in a sync path (a conflict resolved by overwrite instead
  of surfacing both versions).
- Reaching a live provider from a test or from CI.
- Serving `/api/*` or note content from a service-worker cache.

## What is not

- "No authentication": that is the design, and the tailnet is the boundary. It is documented, not overlooked.
- Anything that requires the attacker to already be on the tailnet and able to run code on the operator's
  devices.
- Missing light mode, or the absence of a feature in `PLAN.md`'s non-goals.

## Supported versions

Inky Letters is deployed from `main` and from digest-pinned images. Only the current `main` is supported; there
are no maintenance branches.
