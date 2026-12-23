# Security notes

## Worker read guard

The read guard observes by default. Set `CRUCIBLE_READ_GUARD=enforce` to try experimental enforcement against accidental reads. The provider opens a path after the hook checks it, and project checks run code with the permissions of the account that runs the worker. Crucible does not isolate either case at the operating-system level yet. [Worker permissions and read grants](REFERENCE.md#worker-permissions)
