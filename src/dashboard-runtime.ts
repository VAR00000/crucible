// Idle heap trimming can run two expensive collections just as the watcher polls.
// Collect on allocation pressure instead, favoring a small heap and a single GC thread.
// Only the dashboard uses these options. Other workers keep Node's defaults.
export const dashboardNodeOptions = ['--single-threaded-gc','--optimize-for-size','--no-memory-reducer'] as const;
