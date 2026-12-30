-- All amounts are whole cents. The answer is how much this refund pays out.
def refund (paid refunded asked : Nat) : Nat := min asked (paid - refunded)

theorem neverMoreThanPaid (paid refunded asked : Nat) (before : refunded ≤ paid) :
    refunded + refund paid refunded asked ≤ paid := by
  unfold refund
  omega

-- Answer every line "paid refunded asked" from the comparison.
def main : IO Unit := do
  let stdin ← IO.getStdin
  repeat
    let line ← stdin.getLine
    if line.isEmpty then break
    match line.trim.splitOn " " |>.map String.toNat! with
    | [paid, refunded, asked] => IO.println (refund paid refunded asked)
    | _ => throw (IO.userError s!"Unexpected input: {line}")
