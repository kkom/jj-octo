# Writing software

## Choose the simple, regular solution

That's because special cases, each cheap, together make code nobody can reason about as a whole.

- ❌ An `if` for the one table whose name contains a dot
- ✅ Quoting every table name

## Ask before you drop a case for simplicity

Where the general solution misses a case, name it and ask, rather than add a special case or drop it.

That's because the human decides that trade.

## Make complete fixes and implementations

Fix the root cause. Fix broken, awkward or incomplete code the task meets too, in its own change below the task's.

That's because AI agents make writing code cheap, and a partial workaround leaves a known problem unsolved.

- ❌ Catching an error at the one call site that fails
- ✅ Fixing the function that raises it

## Prefer a synchronization primitive to a check

Where two operations can run at once, or one can finish late, make the wrong order impossible with a synchronization primitive, such as a lock, a version that the write compares, or an idempotency key. ❌ Don't read the state again later to find out whether something went wrong. A check in the transaction or under the lock that makes the write is part of the primitive.

First look online for the established primitive that rules out the whole class of problem. Link its source where the design describes it. Invent one only where none fits, and say why.

That's because a check sees one moment, and another operation can write right after it.

- ❌ Reading a row again after writing it, and writing once more where it changed
- ✅ `UPDATE … WHERE version = $1`, which changes nothing where another write came first
- ❌ A number of our own for each retry of a step, so that a late one can be told apart
- ✅ An [idempotent receiver](https://martinfowler.com/articles/patterns-of-distributed-systems/idempotent-receiver.html), which stores a step's result together with its writes, and gives a retry that result
