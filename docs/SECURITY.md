# Security notes

## Worker read guard

The read guard records reads outside a worker's scope and lets them proceed. The provider opens a path after the hook checks it, and project checks run code with the permissions of the account that runs the worker. Crucible does not isolate either case at the operating-system level yet. [Worker permissions and read grants](REFERENCE.md#worker-permissions)
