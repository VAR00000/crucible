# Keep tracker records outside execution state

The configured [tracker](../../src/tracker.ts) owns external ticket records. Intake binds tickets to retained Crucible work, and [ticket handling](../../src/tickets.ts) reconciles updates against those bindings. Crucible keeps execution ownership and evidence locally so a tracker status change alone cannot establish that an assignment ran or delivered.

The [dashboard tiles](../../tools/dashboard/view.js) identify retained tickets by their tracker binding when available and classify them by their latest retained execution outcome.
