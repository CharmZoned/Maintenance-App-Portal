# Portal review guidance

- Check changed behavior and documentation against the actual role, request status, and assignment rules. Give the current file and line for findings, with a concrete consequence and a focused correction.
- For changes to Supabase, review upgrade compatibility, role and tenant access boundaries, and migration coverage for existing data. Check that changed preview paths use synthetic staging data.
- For an AI pilot PR, review the approved scope and test evidence where they are linked. Report issues in the PR and leave scope changes and release approval to the owner.
