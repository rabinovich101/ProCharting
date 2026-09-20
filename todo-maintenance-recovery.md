# Maintenance incident recovery

- [x] Confirm unrelated maintenance success can resolve a discovery failure.
- [x] Supervise each maintenance action under its own incident key.
- [x] Include the safe database error code in worker diagnostics.
- [x] Verify skipped and unrelated work cannot claim recovery.
- [x] Verify the failed action resolves its incident after succeeding.

## Review

Active-series priority, discovery, notifications, and retention now run in separately supervised
loops with task-specific incident keys. A slow or failed discovery no longer blocks other
maintenance work, and another task's success cannot mark discovery recovered. Only a successful
claimed execution of the affected task resolves its incident. Discovery receives the worker's
abort signal so bounded batches can stop during shutdown.

Worker diagnostics retain the error category and include the logger's sanitized database error
code. The focused worker regression passed: discovery failed with SQLSTATE 57014, active-series
work continued while discovery claims were skipped, the discovery incident remained open, and
only a successful discovery retry resolved it. The test also confirms raw error messages are
excluded from incident details. The data-quality TypeScript build passed.

Only worker.ts, its focused regression, and this checklist were changed by this subtask. Parent
work owns the discovery SQL fix, logger helper, production verification, and deployment.
