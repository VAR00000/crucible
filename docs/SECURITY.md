# Security notes

## Worker read guard

The read guard observes by default. Set `CRUCIBLE_READ_GUARD=enforce` to try experimental enforcement against accidental reads. The provider opens a path after the hook checks it, and project checks run code with the worker's Windows permissions. The restricted Windows worker identity ticket tracks OS-level isolation for both cases. [Worker permissions and read grants](REFERENCE.md#worker-permissions)
