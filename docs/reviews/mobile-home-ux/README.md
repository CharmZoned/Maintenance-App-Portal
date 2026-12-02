# Mobile home review

Mobile home-screen changes for Admin, Landlord, Tenant and Maintenance. KPI tiles stay visible; longer sections can be collapsed, with choices saved separately per account, role and page. Desktop layouts are preserved.

Captures use local seeded demo data at 375×667 with the environment ribbon visible. Baseline: staging commit `d3431253916615d739bac7b19f8af03f77b82a88`. Counts and dates reflect the capture time.

| Role | Before | After |
| --- | --- | --- |
| Admin | ![admin before](admin-before.png) | ![admin after](admin-after.png) |
| Landlord | ![landlord before](landlord-before.png) | ![landlord after](landlord-after.png) |
| Tenant | ![tenant before](tenant-before.png) | ![tenant after](tenant-after.png) |
| Maintenance | ![maintenance before](maintenance-before.png) | ![maintenance after](maintenance-after.png) |

## Review locally

Run `pnpm install --frozen-lockfile` and `pnpm dev:local`, then use each role's quick sign-in. Inspect the KPI destinations, expand/collapse the large sections, reload to check saved choices, and switch accounts/roles to check isolation. The mobile capture spec also checks 320, 390, 430 and 1440px widths, keyboard toggling and enlarged text.

This branch disables Vercel automatic deployments specifically for `codex/mobile-home-ux` using `git.deploymentEnabled` in `vercel.json`. Other branches retain their existing behavior. This PR is for review; merging into staging is a separate deployment decision.
