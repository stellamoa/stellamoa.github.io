// What the PC wrote, with what was done on this phone laid over it. No page and no network in here, so it can be tested alone.
// The rules match PhoneMerged in the PC app (Dalbit.Core/Planning/PhoneBook.cs).
export function laidOver(book, changes) {
  const b = structuredClone(book), by = new Map(b.days.map(d => [d.id, d]));
  for (const c of changes) {
    if (c.kind === 'page') {
      const p = b.plans.find(p => p.id === c.id);
      if (p?.log) p.log.read = Math.max(p.log.read ?? 0, +c.value);
      continue;
    }
    const d = by.get(c.id);
    if (!d) continue;
    if (c.kind === 'done') { d.done = c.value === '1'; if (d.steps) d.steps = d.steps.map(() => d.done); }
    else if (c.kind === 'step' && d.steps && c.step < d.steps.length) { d.steps[c.step] = c.value === '1'; d.done = d.steps.every(Boolean); }
    else if (c.kind === 'move') { d.due ??= d.day; d.day = c.value; if (d.due === d.day) delete d.due; }
  }
  return b;
}

/** The changes the PC has not taken in yet. */
export const waiting = (changes, book, device) => changes.filter(c => c.n > (book?.seen?.[device] ?? 0));

const two = n => String(n).padStart(2, '0');
export const iso = d => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
export const date = s => { const [y, m, d] = s.split('-'); return new Date(y, m - 1, d); };
export const add = (s, n) => { const d = date(s); d.setDate(d.getDate() + n); return iso(d); };
export const weekday = s => date(s).getDay();
export const monday = s => add(s, -((weekday(s) + 6) % 7));

/** How far a plan has got: by pages (or units) when its rows have them, by rows otherwise. */
export function progress(book, plan, today) {
  const rows = book.days.filter(d => d.plan === plan.id), sum = (a, f) => a.reduce((n, d) => n + f(d), 0);
  if (plan.log) {
    const { first, last, read } = plan.log, all = first && last ? last - first + 1 : 0;
    return { rows, all, unit: plan.unit, read: read && first ? Math.min(all || Infinity, Math.max(0, read - first + 1)) : 0, due: null, late: 0, latePages: 0, end: null };
  }
  const counted = rows.some(d => d.count), size = d => counted ? d.count ?? 0 : 1, late = rows.filter(d => !d.done && d.day < today);
  return {
    rows, unit: counted ? plan.unit : '개', all: sum(rows, size), read: sum(rows.filter(d => d.done), size),
    due: sum(rows.filter(d => (d.due ?? d.day) < today), size), late: late.length, latePages: counted ? sum(late, size) : 0,
    end: rows.reduce((m, d) => d.day > m ? d.day : m, ''),
  };
}
