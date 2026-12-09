# Music Operations Suite

Music Operations Suite is an Ohio State capstone project developed by Team TFB
for Brad Henry. It brings campaign report analysis, Mediabase preparation,
and music registration preparation into one dashboard.

## What the system does

- **Marketing analysis** — Processes campaign report PDFs, tracks contact
  feedback across campaigns, and researches public profiles for human review.
  Reports can be started manually or queued for daily pickup.
- **Mediabase preparation** — Uses a local audio tool to check the recording
  and its metadata. The user can preview the prepared Mediabase form before
  deciding whether to submit it.
- **MLC Works** — Checks songwriter and ownership information and exports
  eligible songs to a test Excel workbook. Registration with The Mechanical
  Licensing Collective is still a manual step.

## Getting started

To use the system, start with the **Handoff Guide** for dashboard access,
setup, and operating instructions. The dashboard runs as a Google Apps Script
web app. The Mediabase audio tool runs on the user's computer.

To maintain or extend the system, start with the **Technical Document** for
the architecture, configuration, dependencies, and known limitations.
The Google deployment and credentials are configured separately from the
source code.

## Source code and guides

- [Dashboard and development console](test-console/README.md)
- [Campaign report processing and daily pickup](test-console/DOCUMENT_TEST.md)
- [Mediabase local audio tool](mediabase-agent/)
- [MLC workbook test walkthrough](test-console/MLC_DEV_TEST.md)
- [Main github repo] (https://github.com/leon2026-design/Capstone-Project)
