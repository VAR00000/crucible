# Property tests per language

Each example states the same rule, REFUND-001: refunds never add up to more than the payment, and a customer gets back what is still open. The versions are those it was tried with. Use the project's own version and check its documentation when something differs.

| Language | Library | Left out of the ordinary run by | Command of the check |
| --- | --- | --- | --- |
| JavaScript, TypeScript | fast-check 5 | a file outside the runner's pattern | `node --test properties/refund.js` |
| Python | Hypothesis 6 with pytest | `testpaths = ["tests"]` for the ordinary tests | `python -m pytest properties/test_refund.py` |
| Go | pgregory.net/rapid 1 | a build tag | `go test -tags property -run Refund001 ./shop` |
| Rust | proptest 1 | a test target behind a feature | `cargo test --features property-tests --test refund_property` |
| .NET | FsCheck 3 (not tried) | a test project of its own | `dotnet test Shop.PropertyTests` |

## JavaScript and TypeScript

`fc.assert` can return a promise. Without `await` a broken rule can look like a passed test.

```js
import test from 'node:test';
import * as fc from 'fast-check';
import {refund} from '../refund.js';

const cents = fc.nat({max: 1000});

test('REFUND-001 refunds never add up to more than the payment', async () => {
  await fc.assert(fc.property(cents, fc.array(cents), (paid, requests) => {
    let refunded = 0;
    for (const asked of requests) refunded += refund(paid, refunded, asked);
    return refunded === Math.min(paid, requests.reduce((sum, asked) => sum + asked, 0));
  }), {seed: Number(process.env.TEST_SEED ?? 1), numRuns: 500});
});
```

A failure prints the seed and the smallest counterexample. `TEST_SEED=7` tries other inputs.

## Python

Without this profile, Hypothesis picks new inputs on every run and replays failures from a local database. In `properties/conftest.py`:

```python
from hypothesis import settings

settings.register_profile("repeatable", derandomize=True, database=None, max_examples=500, deadline=None)
settings.register_profile("seeded", settings.get_profile("repeatable"), derandomize=False)
settings.load_profile("repeatable")
```

```python
from hypothesis import given, strategies as st

cents = st.integers(min_value=0, max_value=1000)

@given(cents, st.lists(cents, max_size=10))
def test_refund_001_never_more_than_the_payment(paid, requests):
    refunded = 0
    for asked in requests:
        refunded += refund(paid, refunded, asked)
    assert refunded == min(paid, sum(requests))
```

`--hypothesis-profile=seeded --hypothesis-seed=7` tries other inputs. With the `repeatable` profile alone, the seed has no effect. `@example(...)` keeps a failing one. Add `.hypothesis/` to `.gitignore`.

## Go

Setting the seed in the test package keeps `go test ./...` working in packages without rapid, which refuse `-rapid.seed`.

```go
//go:build property

func init() { _ = flag.Set("rapid.seed", "1") }

func TestRefund001NeverMoreThanThePayment(t *testing.T) {
	rapid.Check(t, func(t *rapid.T) {
		cents := rapid.IntRange(0, 1000)
		paid := cents.Draw(t, "paid")
		requests := rapid.SliceOfN(cents, 0, 10).Draw(t, "requests")
		refunded, sum := 0, 0
		for _, asked := range requests {
			refunded += Refund(paid, refunded, asked)
			sum += asked
		}
		if refunded != min(paid, sum) {
			t.Fatalf("refunded %d of %d", refunded, paid)
		}
	})
}
```

`-rapid.seed=7` in that package tries other inputs. A failure is saved under `testdata/rapid/`. A pattern after `-run` that matches nothing passes, so look for `PASS: TestRefund001`.

## Rust

In `Cargo.toml` a feature `property-tests = []` and a `[[test]]` target `refund_property` with `required-features = ["property-tests"]`. In `tests/refund_property.rs`:

```rust
use proptest::prelude::*;
use proptest::test_runner::RngSeed;

proptest! {
    #![proptest_config(ProptestConfig { cases: 500, rng_seed: RngSeed::Fixed(1), ..ProptestConfig::default() })]
    #[test]
    fn refund_001_never_more_than_the_payment(paid in 0u32..=1000, requests in prop::collection::vec(0u32..=1000, 0..10)) {
        let mut refunded = 0;
        for asked in &requests { refunded += refund(paid, refunded, *asked); }
        prop_assert_eq!(refunded, paid.min(requests.iter().sum()));
    }
}
```

A failing input is saved beside the test as `tests/refund_property.proptest-regressions`, or under `proptest-regressions/` for a test in `src/`, and tried first on the next run. Commit it.

## .NET

FsCheck prints two numbers after a failure. `[Property(Replay = "<first>,<second>", MaxTest = 500)]` fixes them. This was read in its documentation and not tried here, so confirm that two runs give the same inputs.
