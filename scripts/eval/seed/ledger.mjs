export function normalizeLabel(value) {
  return value.trim();
}

export function formatTotal(cents) {
  return '$' + (cents / 100).toFixed(2);
}

export function subtotal(items) {
  return items.reduce((total, item) => total + item.cents, 0);
}

export function totalsByCategory(items) {
  const totals = new Map();
  for (const item of items) {
    if (totals.has(item.category)) {
      totals.set(item.category, totals.get(item.category) + item.cents);
    } else {
      totals.set(item.category, item.cents);
    }
  }
  return totals;
}

export function inDateRange(items, start, end) {
  return items.filter(item => start <= item.date && item.date < end);
}

export function sortByDate(items) {
  return items.sort((a, b) => a.date.localeCompare(b.date));
}

export class Ledger {
  #entries = new Map();

  add(entry) {
    if (this.#entries.has(entry.id)) throw new Error('Duplicate ID');
    this.#entries.set(entry.id, {...entry});
  }

  entries() {
    return [...this.#entries.values()].map(entry => ({...entry}));
  }

  balance() {
    return subtotal(this.entries());
  }
}
