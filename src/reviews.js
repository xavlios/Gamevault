// Steam's review rating labels, from the share of positive reviews and how many there are.
// Steam doesn't return a label for "Recent reviews" (last 30 days), so we compute it the same way the store does.
export function ratingLabel(positive, negative) {
  const total = positive + negative;
  if (total < 10) return total ? `${total} user review${total === 1 ? '' : 's'}` : 'No user reviews';
  const pct = (positive / total) * 100;
  if (pct >= 80) return pct >= 95 && total >= 500 ? 'Overwhelmingly Positive' : total >= 50 ? 'Very Positive' : 'Positive';
  if (pct >= 70) return 'Mostly Positive';
  if (pct >= 40) return 'Mixed';
  if (pct >= 20) return 'Mostly Negative';
  return total >= 500 ? 'Overwhelmingly Negative' : total >= 50 ? 'Very Negative' : 'Negative';
}
