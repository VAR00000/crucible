export function refund(paid, refunded, asked) { return Math.min(asked, paid - refunded); }
