// Picks a category for a bank alert. First it reuses the category you last gave the same payee
// (so fixing one alert teaches it), then simple keyword rules, then a default.

export const CATEGORIES = {
  out: ['Food', 'Coffee', 'Transport', 'Phone and internet', 'Bills', 'Rent', 'Shopping', 'Health', 'Family', 'Loan', 'Transfer', 'Own transfer', 'Other'],
  in: ['Salary', 'Freelance', 'Sales', 'Gift', 'Refund', 'Loan', 'Transfer', 'Own transfer', 'Other'],
};

/** Money moved between your own accounts: shown in History, but not counted as income or spending. */
export const OWN_TRANSFER = 'Own transfer';

const RULES = [
  ['out', 'Transport', /\b(grab|pass ?app|tada|taxi|tuk|petrol|fuel|caltex|ptt|tela|sokimex|parking)\b/i],
  ['out', 'Phone and internet', /\b(cellcard|smart(?: axiata)?|metfone|seatel|top ?up|internet|ezecom|opennet|sinet)\b/i],
  ['out', 'Coffee', /\b(coffee|cafe|café|amazon|brown|tube|starbucks|koi|chatime|tea|boba)\b/i],
  ['out', 'Food', /\b(restaurant|food ?panda|nham ?24|e-?gets|bbq|noodle|kfc|burger|pizza|bakery|lucky|kitchen|food)\b/i],
  ['out', 'Shopping', /\b(mart|market|aeon|chip ?mong|makro|supermarket|store|mall|shop)\b/i],
  ['out', 'Bills', /\b(edc|electric|electricity|ppwsa|water supply|bill|insurance)\b/i],
  ['out', 'Health', /\b(pharmacy|hospital|clinic|dental|medical)\b/i],
  ['out', 'Rent', /\b(rent|landlord|apartment|condo)\b/i],
  ['in', 'Salary', /\b(salary|payroll|wage)\b/i],
  ['in', 'Refund', /\b(refund|reversal|cashback)\b/i],
];

export async function pickCategory({ type, counterparty, text }, lastCategoryFor) {
  if (counterparty && lastCategoryFor) {
    const learned = await lastCategoryFor(counterparty, type);
    if (learned) return learned;
  }
  const hay = [counterparty, text].filter(Boolean).join(' ');
  for (const [t, cat, re] of RULES) if (t === type && re.test(counterparty || '')) return cat;
  for (const [t, cat, re] of RULES) if (t === type && counterparty == null && re.test(hay)) return cat;
  return 'Transfer';
}
