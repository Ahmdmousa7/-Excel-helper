# ADR-0009 — A Chrome extension, logged in to the merchant's account with the backdoor (magic) link

**Status:** Accepted
**Date:** 2026-12-21
**Deciders:** Maintainer (Ahmdmousa7)

> In the context of the Account Setup team uploading a customer's prepared product files to that customer's Rewaa account from a Zoho task, facing a manual loop of opening the task, finding or creating the backdoor link, logging in, and uploading each template by hand, I decided to ship Rewaa Helper also as a Manifest V3 Chrome extension that reads the open Zoho task and admin tabs, logs in to the merchant's account with the task's backdoor link through Cognito `CUSTOM_AUTH`, and uploads through the platform API, accepting broad host permissions on Zoho, the Rewaa platform and AWS, and that the team's existing practice of noting the link on the task and extending backdoor access is carried over as it is.

## Context

- [ADR-0005](ADR-0005-no-accounts-no-backend.md): no accounts, no backend. Whatever logs in must run in the operator's own browser, with the operator's own sessions.
- The team already does this with the Account Setup userscript (4.28, API mode). The extension reuses its endpoints and its order of steps (`services/rewaa/platform.ts`, `services/rewaa/connect.ts`).
- A web page cannot read another site's tabs or call the platform cross-origin. An extension can, scoped by `host_permissions`.

## Decision

| Part | What | Where |
|---|---|---|
| Packaging | MV3 extension: `tabs`, `scripting`, `storage`; hosts `crm.zoho.com`, `platform.rewaatech.com`, `admin.platform.rewaatech.com`, Cognito `ap-south-1` and `*.amazonaws.com` (the pre-signed upload URL the platform returns) | `extension/manifest.json` |
| Finding the link | The task's notes first; else a new one from the admin API, with the admin token of an admin tab the operator already has open | `connect.ts`, `adminBacklink` |
| Login | The link's code answers a Cognito `CUSTOM_AUTH` challenge; the `IdToken` is the Bearer for this run | `loginWithLink` |
| Client id | A setting saved once in `chrome.storage`, or read from a logged-in platform tab; never in the code | `chromeBridge` |
| Safety | The link's email must equal the task's email; a dry run changes nothing, not even backdoor access | `connect.ts`, `adminBacklink` |

## What is stored, and where

| Item | Stored | Why |
|---|---|---|
| Merchant `IdToken` | Memory only, for the run | A token is a credential; nothing persists it |
| Admin token | Read from the open admin tab per call; not kept | Same |
| Cognito client id | `chrome.storage` | Not a secret, but kept out of the public repository |
| Backdoor link | **A note on the Zoho task** (when the tool creates one) | The team's existing practice: the next person on the task reuses the link instead of creating another |

## Consequences and known risks

- **The link in the Zoho note is a credential.** Anyone who can read the task can log in to the merchant's account until the link expires. Kept deliberately (maintainer's decision, 2026-12-21): it is the team's existing practice, and the next person on the task reuses the link instead of creating another.
- **Extending backdoor access: 30 days from today** (maintainer's decision, 2026-12-21). The admin API counts `extensionDays` from the *old* expiry date (noted in the userscript 4.28), so `adminBacklink` asks for the days since expiry plus 30, capped at 365 per call; an account expired over a year ago is extended again until access is open. Either way access ends 30 days from today, never a year. A literal 30 would leave a long-lapsed account still closed. Covered by `platform-run.test.ts`.
- Broad host permissions (`*.amazonaws.com`) are needed because the platform returns a pre-signed upload URL whose host is not fixed. Reviewers should treat any new host as a decision, not a detail.
- Real runs on a client's account need the maintainer's explicit go-ahead; tests use made-up accounts and links only (`owner@demo.test`).

## Alternatives

| Option | Why not |
|---|---|
| Keep the userscript only | It works, but cannot host the file preparation steps; the team would still switch tools mid-task |
| A backend that logs in for the operator | Rejected by ADR-0005; it would also hold merchant credentials server-side |
| Operator logs in by hand, tool only prepares files | The status quo for the last step; slow and error-prone across several templates |
