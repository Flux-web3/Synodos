# Provider enquiries: drafts (NOT submitted)

**Status:** drafts prepared on 23 Nov 2026 for founder review.

- **Nothing has been submitted**, and no ticket has been opened.
- No terms have been accepted, and no representation has been made on the founder's behalf.
- Submit only after founder approval, from the founder's own account. Record the date, ticket ID and the
  written answer in DEC-011 and [phase2-hosting-compliance-assessment.md](phase2-hosting-compliance-assessment.md).

**Accuracy rules for every enquiry:**

- describe SYNODOS as a commercial product under development, never as personal experimentation;
- do not claim any approval exists;
- ask specific questions.

## 1. Vercel

**Where to submit:**

- Vercel Support from the founder's account (Dashboard → Help / Support). The fair-use guidelines direct
  uncertain cases to Vercel Support.
- If the Hobby account cannot open a ticket, use the official contact or sales form on vercel.com.
- The community forum is **not** a substitute for a written answer from Vercel.

**Account context to include:** team "My Personals" (Hobby). Do not include secrets or URLs of FortaFlow.

> **Subject:** Hobby plan eligibility: private, pre-revenue closed beta of a company-owned SaaS
>
> Hello Vercel team,
>
> I am the founder of SYNODOS, a prediction-market research and trade-reporting web application owned by
> my company, Oikodomos. SYNODOS is intended to become a paid, subscription-based commercial service. It
> has not launched and has no revenue, customers, payments, advertising or pricing page.
>
> Current state:
>
> - It is a Next.js 16 application. Its API runs inside the same Vercel project as server functions.
> - The database is an external PostgreSQL provider.
> - Every page and API route sits behind an access key shared privately with invited testers (people
>   outside the company, up to about 30), before the normal sign-in.
> - Testers create SYNODOS accounts. They never use Vercel accounts.
> - It uses synthetic market data and simulated (paper) trading only. There are no real-money
>   transactions and no connections to third-party trading platforms.
>
> Questions:
>
> 1. Under the Terms of Service and the Fair Use Guidelines, is this closed beta "commercial usage" that
>    requires Pro, given that the product is company-owned and intended for future commercial sale but
>    currently earns nothing?
> 2. Does it change the answer that the testers are external people, not only me?
> 3. If Hobby is not permitted, is there any approved arrangement for pre-revenue company development
>    other than Pro (for example a startup programme)?
> 4. If Hobby is permitted for now, which event would require us to move to Pro: inviting testers,
>    publishing a pricing page, opening public sign-up, or taking the first payment?
> 5. Please confirm whether a Pro trial would convert to a paid plan automatically, and whether it requires
>    a payment method.
>
> A written answer we can keep on file would be appreciated. Thank you.

## 2. Supabase

**Where to submit:**

- Supabase Support from the founder's account (Dashboard → Help → Support / `supabase.com/dashboard/support/new`).
- The docs note that support access is a paid-plan benefit. If a Free account cannot open a ticket, use the
  contact form on supabase.com. Do not rely on community answers.

> **Subject:** Free plan: commercial SaaS using Supabase only as its internal PostgreSQL backend
>
> Hello Supabase team,
>
> I am the founder of SYNODOS, a prediction-market research and trade-reporting web application owned by
> my company, Oikodomos. SYNODOS is intended to become a subscription-based commercial service. It is
> pre-launch and pre-revenue.
>
> Intended use of Supabase:
>
> - **Database:** one project in a dedicated organisation, used purely as PostgreSQL.
> - **Disabled features:** the Data API is disabled. Supabase Auth, Storage and Realtime are not used.
> - **Connections:** our own server code connects through the Supavisor pooler as a least-privilege
>   database role.
> - **End users:** users register with SYNODOS's own authentication, which keeps its sessions in our
>   tables. They never receive Supabase credentials, keys or dashboard access, and never interact with
>   Supabase directly.
> - **Data:** user and tenant data (accounts, settings, simulated trades and reports) is stored in the
>   database.
> - **Current phase:** a private closed beta for up to about 30 invited external testers, using synthetic
>   data and simulated (paper) trading only.
>
> Questions:
>
> 1. The Terms limit use to the Customer's "internal business purposes" and to "Authorized Users", on a
>    non-sublicensable basis. May a commercial SaaS use Supabase as its hidden PostgreSQL backend, with its
>    own external customers using the application but holding no Supabase accounts?
> 2. Are those external end users "Authorized Users", or third parties outside that definition? Is this
>    use consistent with the non-sublicensing and no-resale provisions?
> 3. Does having the Data API and Supabase Auth disabled change the analysis?
> 4. Is this use permitted on the **Free** plan during a closed beta? At what point (external testers,
>    paying customers, public launch) would a paid plan be required?
> 5. Does any supplemental term, acceptable-use policy or plan restriction apply to this use?
> 6. The docs say a paused Free project can be restored for 90 days. We have also seen "up to 1 year".
>    Which is current?
> 7. Free projects count per Owner/Admin across organisations. Please confirm that pausing an existing
>    project in another organisation we administer frees a slot for a new project in a separate
>    organisation.
>
> A written answer we can keep on file would be appreciated. Thank you.

## 3. Cloudflare (only if a Workers option is ever reconsidered)

**Not needed now.** Workers Free is technically unsuitable
([assessment](phase2-hosting-compliance-assessment.md) §7). Keep this draft only for a future paid-plan
evaluation.

**Where to submit:** Cloudflare Support from the account dashboard. Free-plan accounts may only have the
community and documentation; the founder should check which channel applies.

> **Subject:** Workers: commercial pre-revenue SaaS on the Free or Paid plan
>
> Hello Cloudflare team,
>
> My company, Oikodomos, is building SYNODOS, a commercial, subscription-intended web application
> (Next.js), currently pre-revenue and in a private closed beta with invited external testers. We are
> evaluating Workers with Hyperdrive in front of an external PostgreSQL database.
>
> 1. Do the Self-Serve Subscription Agreement and the Workers Free plan permit commercial use by a company
>    for a product that is not yet earning revenue?
> 2. Is the 10 ms CPU limit per request on Workers Free a hard per-request limit, or is it enforced on
>    average?
> 3. Does `crypto.subtle` PBKDF2 in production still cap iterations at 100,000?
>
> Thank you.
