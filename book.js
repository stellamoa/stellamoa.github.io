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

// ---------------------------------------------------------------- the timetable (books of PC 0.48 and later)

/** The timetable of a day: one whose period covers it (the latest to start), else the one picked on the PC. */
export function tableOn(book, day) {
  const all = book.tables ?? [], cover = all.filter(t => (t.from || t.until) && (!t.from || day >= t.from) && (!t.until || day <= t.until));
  return cover.reduce((a, t) => !a || (t.from ?? '') > (a.from ?? '') ? t : a, null) ?? all.find(t => t.id === book.table) ?? null;
}

export const minutes = clock => { const [h, m] = clock.split(':'); return h * 60 + +m; };

/** A column's lessons, the same subject in periods right after each other as one. A meal in between keeps them apart. */
export function lessons(table, column) {
  const list = [];
  column?.subjects.forEach((name, i) => {
    if (!name) return;
    const last = list.at(-1);
    if (last && last.to === i - 1 && last.name.toLowerCase() === name.toLowerCase() && !table.periods[i - 1].meal) { last.to = i; last.end = table.periods[i].end; }
    else list.push({ name, from: i, to: i, start: table.periods[i].start, end: table.periods[i].end });
  });
  return list;
}
export const columnOn = (table, day) => table?.columns.find(c => c.days.includes(weekday(day)));

/** Where the day stands at a time: the lesson going on and its period, the next one, and a meal going on. */
export function standing(table, day, at) {
  const list = lessons(table, columnOn(table, day)), now = list.find(l => at >= minutes(l.start) && at < minutes(l.end)) ?? null;
  const meal = table.periods.findIndex((p, i) => p.meal && at >= minutes(p.end) && at < minutes(table.periods[i + 1]?.start ?? p.end));
  return {
    list, now, next: list.find(l => minutes(l.start) > at) ?? null,
    period: now ? table.periods.findLastIndex((p, i) => i >= now.from && i <= now.to && at >= minutes(p.start)) : -1,
    meal: !now && meal >= 0 ? { name: table.periods[meal].meal, end: table.periods[meal + 1].start } : null,
  };
}

/** What is still to come of the days counted down to: the PC may have been off since it wrote them. */
export const counts = (book, today) => (book.counts ?? []).filter(c => (c.until ?? c.day) >= today);
export const daysTo = (day, today) => Math.round((date(day) - date(today)) / 864e5);
export const dday = (day, today) => { const n = daysTo(day, today); return n === 0 ? 'D-Day' : n > 0 ? `D-${n}` : `D+${-n}`; };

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
