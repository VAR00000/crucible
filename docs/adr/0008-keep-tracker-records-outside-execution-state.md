# Keep tracker records outside execution state

The configured [tracker](../../src/project/tracker.ts) owns external ticket records. Intake binds tickets to retained Crucible work, and [ticket handling](../../src/work/tickets.ts) reconciles updates against those bindings. Crucible keeps execution ownership and evidence locally so a tracker status change alone cannot establish that an assignment ran or delivered.

The [dashboard tiles](../../tools/dashboard/view.js) identify retained tickets by their tracker binding when available and classify them by their latest retained execution outcome.

The [project graph](../../tools/dashboard/view.js) combines retained outcomes with a [read-only open issue query](../../src/dashboard/dashboard-tracker.ts) for the selected registered project. The GitHub adapter enumerates open repository issues, and the Azure DevOps adapter queries the configured organization and project with its configured closed state and any type or area filters. These reads leave the tracker and the Factory's execution records untouched.

The graph uses canonical tracker identity and the newest retained goal for the execution state. An open issue moves a previously delivered ticket into the graph's tracker queue, marked Open again. Its retained delivery record still supplies the history, and a tracker close alone supplies no execution evidence. Issues without retained work appear in one line after the retained requests, which opens their list. Recognized priority labels take precedence, followed by a positive `Queue position N` in the issue body and then issue number. Issue number breaks ties. The list names what an issue's `Depends on #N` declarations wait for among the project's other undelivered tickets in the same tracker, including dependencies that form a cycle. These waits describe tracker data. If the query fails, the project graph displays retained work with a short note.

Numeric labels such as `P1` and `priority: 1` use the stated rank, with smaller values first. Named priority labels use ranks 0 for urgent or critical, 1 for high, 2 for medium or normal, and 3 for low.

The dashboard tiles and their drill-downs use the same canonical tracker identity as the graph. For retained records without that identity, they use the tracker URL, then the tracker label, then the goal and outcome keys.
