-- Input and output flags mean pending and authorized to pay, respectively.
def release (pending : Bool) : Bool × Bool := (false, pending)

theorem releaseOnce (pending : Bool) : (release pending).2 = pending ∧ (release (release pending).1).2 = false := by
  exact ⟨rfl, rfl⟩


def main : IO Unit := do
  for pending in [false, true] do
    let (next, paid) := release pending
    IO.println s!"{pending} {next} {paid}"
