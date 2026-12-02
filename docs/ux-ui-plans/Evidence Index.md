# Landlord Gopher Mobile Audit Evidence

The matrix and journey captures use synthetic data from the December 2, 2026 audit. The visual baseline is staging commit `3fe8799`. The pink LOCAL ribbon identifies two authentication captures and the second session used for the chat check. Individual screenshots are unaltered. The comparison images place those screenshots side by side.

[Full audit](Landlord%20Gopher%20Mobile%20Audit.md) · [Layout measurements](evidence/viewport-measurements.json) · [Pinned source](https://github.com/CharmZoned/Maintenance-App-Portal/commit/3fe8799c3dd59d6be4a847141c95a7607a787f88)

## Four role homes

![Tenant, landlord, maintenance and administrator homes at 390 CSS px](evidence/role-homes-390.jpg)

### Viewport matrix

| Screen | 320 × 568 | 375 × 667 | 390 × 844 | 414 × 896 | 430 × 932 |
| --- | --- | --- | --- | --- | --- |
| Tenant Home | [320](evidence/02-tenant-home-320.jpg) | [375](evidence/02-tenant-home-375.jpg) | [390](evidence/02-tenant-home-390.jpg) | [414](evidence/02-tenant-home-414.jpg) | [430](evidence/02-tenant-home-430.jpg) |
| Landlord Home | [320](evidence/16-landlord-home-320.jpg) | [375](evidence/16-landlord-home-375.jpg) | [390](evidence/16-landlord-home-390.jpg) | [414](evidence/16-landlord-home-414.jpg) | [430](evidence/16-landlord-home-430.jpg) |
| Maintenance My Jobs | [320](evidence/28-worker-home-320.jpg) | [375](evidence/28-worker-home-375.jpg) | [390](evidence/28-worker-home-390.jpg) | [414](evidence/28-worker-home-414.jpg) | [430](evidence/28-worker-home-430.jpg) |
| Admin Dashboard | [320](evidence/34-admin-home-320.jpg) | [375](evidence/34-admin-home-375.jpg) | [390](evidence/34-admin-home-390.jpg) | [414](evidence/34-admin-home-414.jpg) | [430](evidence/34-admin-home-430.jpg) |
| Tenant Inbox | [320](evidence/08-tenant-inbox-320.jpg) | [375](evidence/08-tenant-inbox-375.jpg) | [390](evidence/08-tenant-inbox-390.jpg) | [414](evidence/08-tenant-inbox-414.jpg) | [430](evidence/08-tenant-inbox-430.jpg) |
| Landlord Inbox | [320](evidence/26-landlord-inbox-320.jpg) | [375](evidence/26-landlord-inbox-375.jpg) | [390](evidence/26-landlord-inbox-390.jpg) | [414](evidence/26-landlord-inbox-414.jpg) | [430](evidence/26-landlord-inbox-430.jpg) |
| Maintenance Inbox | [320](evidence/31-worker-inbox-320.jpg) | [375](evidence/31-worker-inbox-375.jpg) | [390](evidence/31-worker-inbox-390.jpg) | [414](evidence/31-worker-inbox-414.jpg) | [430](evidence/31-worker-inbox-430.jpg) |
| Admin Inbox | [320](evidence/35-admin-inbox-320.jpg) | [375](evidence/35-admin-inbox-375.jpg) | [390](evidence/35-admin-inbox-390.jpg) | [414](evidence/35-admin-inbox-414.jpg) | [430](evidence/35-admin-inbox-430.jpg) |
| Tenant request detail | [320](evidence/06-tenant-request-detail-320.jpg) | [375](evidence/06-tenant-request-detail-375.jpg) | [390](evidence/06-tenant-request-detail-390.jpg) | [414](evidence/06-tenant-request-detail-414.jpg) | [430](evidence/06-tenant-request-detail-430.jpg) |
| Tenant office conversation | [320](evidence/15-tenant-office-thread-320.jpg) | [375](evidence/15-tenant-office-thread-375.jpg) | [390](evidence/15-tenant-office-thread-390.jpg) | [414](evidence/15-tenant-office-thread-414.jpg) | [430](evidence/15-tenant-office-thread-430.jpg) |

## Messaging checks

![An open tenant conversation before reload and after reload](evidence/office-reply-comparison.jpg)

| Check | Observation | Evidence |
| --- | --- | --- |
| Foreground reply | Tenant send was persisted. The tenant receiver stayed unchanged for 12 seconds after the admin posted a reply. Reload showed both bubbles. | [Sent](evidence/15a-tenant-office-sent-390.jpg) · [Before reload](evidence/15b-tenant-office-receiver-before-refresh-390.jpg) · [After reload](evidence/15c-tenant-office-receiver-after-refresh-390.jpg) |
| Audience change | “Visible to tenant” stayed selected after returning to the inbox and choosing a second request. The test ended before sending. | [First request](evidence/36a-admin-shared-audience-first-390.jpg) · [Second request](evidence/36b-admin-shared-audience-next-390.jpg) |
| Completed request | The tenant’s Messages route displayed a composer. The related completed Timeline stated that Messages were closed. | [Thread composer](evidence/09-tenant-closed-thread-390.jpg) · [Closed Timeline](evidence/10a-tenant-closed-timeline-390.jpg) |
| First contact | The Admin New message button announced a coming-soon state. People › Message for a linked owner without history showed an unavailable conversation. | [New message toast](evidence/35a-admin-new-message-toast-390.jpg) · [First contact](evidence/38a-admin-first-contact-unavailable-390.jpg) |
| HTTP 503 recovery | An intercepted local send failed before a write. The composer retained the draft. A second Send after recovery succeeded and the earlier failure banner was still present. | [Failure](evidence/57-chat-send-error-390.jpg) · [Manual retry](evidence/57a-chat-manual-send-retry-390.jpg) |
| Size and context | The owner’s office composer had a related-request draft. After focus and resize to 390 × 420, the composer was below the visible area. | [Office DM](evidence/27-landlord-office-390.jpg) · [Related request](evidence/27a-landlord-request-office-link-390.jpg) · [Short viewport](evidence/27b-landlord-chat-short-viewport-390.jpg) |
| Read and navigation | Tenant notification feed showed real seeded unread events. Browser Back from a thread opened from the inbox went to Home. The unavailable screen remained generic on a normal viewer switch. | [Bell](evidence/07-tenant-notifications-390.jpg) · [Unavailable conversation](evidence/27c-unavailable-conversation-worker-390.jpg) |

## Numbered journey captures

### 1. Sign-in, approval, and account

Sign-in and role gate rendered correctly. The reset request and expired link states had recovery paths. The pending maintenance account stayed in the approval gate. [Sign-in](evidence/01-sign-in-390.jpg) · [Reset request](evidence/58-password-reset-request-390.jpg) · [Expired reset](evidence/58a-password-reset-link-state-390.jpg) · [Pending approval](evidence/59-pending-approval-390.jpg) · [Account menu](evidence/14a-portal-account-menu-390.jpg)

### 2. Tenant repair, ledger, and documents

The request form and tracking are built as phone screens. The Home order delays entry to the form. The document detail remains after the list, and the live ledger opens beside a disconnected payment preview. [Requests](evidence/03-tenant-requests-390.jpg) · [320 px submission form](evidence/04-tenant-submit-320.jpg) · [Saved request](evidence/05-tenant-request-submitted-390.jpg) · [Document list](evidence/11-tenant-documents-390.jpg) · [Where Download appears](evidence/11b-tenant-document-download-390.jpg) · [Ledger](evidence/12-tenant-ledger-390.jpg) · [Payment preview](evidence/13-tenant-payment-preview-390.jpg) · [Account](evidence/14-tenant-account-390.jpg)

An isolated failure of the optional document count hid the Home body. Retry after restoring that read brought it back. [Unavailable Home body](evidence/56a-tenant-home-document-count-error-390.jpg) · [Restored body](evidence/56-tenant-home-recovered-390.jpg)

### 3. Owner portfolio and office work

The owner can use phone cards, property-specific tabs, scoped requests and rent history. Prominent policy labels help distinguish read-only rent from staff collection. The property overview compresses many tabs, and Share a document still needs consistent field/error semantics. [Mobile menu](evidence/16a-landlord-menu-320.jpg) · [Maintenance](evidence/18-landlord-maintenance-390.jpg) · [Report an issue](evidence/19-landlord-report-issue-390.jpg) · [Recent activity](evidence/20-landlord-activity-390.jpg) · [Properties](evidence/21-landlord-properties-390.jpg) · [Property](evidence/22-landlord-property-390.jpg) · [Units tab](evidence/22a-landlord-property-units-390.jpg) · [Unit detail](evidence/22b-landlord-unit-390.jpg) · [Rent roll](evidence/23-landlord-rent-roll-390.jpg) · [Payment history](evidence/24-landlord-payment-history-390.jpg) · [Documents](evidence/25-landlord-documents-390.jpg) · [Share entry](evidence/25a-landlord-share-document-390.jpg)

### 4. Maintenance visits and assigned work

My Jobs and Calendar are structured around real field tasks. The top summary leaves job identity and entry instructions inside Upcoming. The assigned job has a mobile action bar and real task context. [Expanded Upcoming](evidence/28a-worker-upcoming-390.jpg) · [Calendar](evidence/29-worker-calendar-390.jpg) · [Calendar visit](evidence/29a-worker-calendar-selected-visit-390.jpg) · [Assigned detail](evidence/30-worker-job-detail-390.jpg) · [Request discussion](evidence/32-worker-request-thread-390.jpg) · [Account](evidence/33-worker-account-390.jpg)

### 5. Administrator operations

Mobile cards work well for properties, request detail and documents. Scroll strips and some table layouts carry desktop density into the phone workspace. The new request dialog is actionable, though the list’s filters consume much of a 320 px phone screen. The internal photo lightbox was usable on the seeded file. [Drawer](evidence/34a-admin-drawer-320.jpg) · [Maintenance at 320 px](evidence/39-admin-maintenance-320.jpg) · [New request](evidence/39a-admin-new-request-390.jpg) · [Request detail](evidence/37-admin-request-detail-390.jpg) · [Photo](evidence/37a-admin-request-photo-390.jpg) · [Properties](evidence/41-admin-properties-390.jpg) · [Property](evidence/42-admin-property-390.jpg) · [Unit](evidence/43-admin-unit-390.jpg) · [Rent at 320 px](evidence/44-admin-rent-320.jpg) · [Leases at 320 px](evidence/45-admin-leases-320.jpg) · [Documents at 320 px](evidence/46-admin-documents-320.jpg) · [Calendar at 320 px](evidence/47-admin-calendar-320.jpg)

People uses a shared tab shell with phone cards, but the last tabs require a horizontal scroll on a narrow phone. Listings and applications showed meaningful empty states, with publishing described as future functionality. Settings and Account provide conventional forms. Legacy/direct staff routes and the internal Foundation sample also rendered. [Approvals](evidence/40-admin-people-approvals-390.jpg) · [Tenants at 320 px](evidence/40b-admin-people-tenants-320.jpg) · [Landlords](evidence/38-admin-people-landlords-390.jpg) · [Team](evidence/40a-admin-people-team-390.jpg) · [Vendors](evidence/40c-admin-people-vendors-390.jpg) · [Listings](evidence/48-admin-listings-390.jpg) · [Applications](evidence/49-admin-applications-390.jpg) · [Settings](evidence/50-admin-settings-390.jpg) · [Account](evidence/51-admin-account-390.jpg) · [Landlords direct route](evidence/52-admin-landlords-390.jpg) · [Tenants direct route](evidence/53-admin-tenants-390.jpg) · [Tenant detail](evidence/53a-admin-tenant-detail-390.jpg) · [Users direct route](evidence/54-admin-users-390.jpg) · [Foundation](evidence/55-admin-foundation-390.jpg)

### 6. New staging request checks

Commit `7541ce1` preserved the assigned worker’s available start action. The completed tenant request still had a chat composer in Messages and a closed discussion in its Timeline. These images are from the follow-up build. [Assigned worker action](evidence/61-current-assigned-job-actions-390.jpg) · [Completed Timeline](evidence/60-current-closed-request-timeline-390.jpg) · [Composer in Messages](evidence/60a-current-closed-request-composer-390.jpg)
