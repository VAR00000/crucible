# Security notes

## Worker read guard

The hook guards against accidental and casual reads. The provider opens a path after the hook checks it, and project checks run code with the worker's Windows permissions. The restricted Windows worker identity ticket tracks OS-level isolation for both cases. [Worker permissions and read grants](REFERENCE.md#worker-permissions)
