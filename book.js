// What the PC wrote, with what was done on this phone laid over it. No page and no network in here, so it can be tested alone.
// The rules match PhoneMerged in the PC app (Dalbit.Core/Planning/PhoneBook.cs).
export function laidOver(book, changes) {
  const b = structuredClone(book), by = new Map(b.days.map(d => [d.id, d])), items = new Map((b.items ?? []).map(i => [i.id, i]));
  for (const c of changes) {
    if (c.kind === 'page') {
      const p = b.plans.find(p => p.id === c.id);
      if (p?.log) p.log.read = Math.max(p.log.read ?? 0, +c.value);
      continue;
    }
    if (b.items && !by.has(c.id)) { overItem(b, items, c); continue; }
    const d = by.get(c.id);
    if (!d) continue;
    if (c.kind === 'done') { d.done = c.value === '1'; if (d.steps) d.steps = d.steps.map(() => d.done); }
    else if (c.kind === 'step' && d.steps && c.step < d.steps.length) { d.steps[c.step] = c.value === '1'; d.done = d.steps.every(Boolean); }
    else if (c.kind === 'move') { d.due ??= d.day; d.day = c.value; if (d.due === d.day) delete d.due; }
  }
  return b;
}

function overItem(b, items, c) {
  const i = items.get(c.id);
  if (c.kind === 'add' && !i) {
    const span = c.end && minutes(c.end) <= minutes(c.start) && minutes(c.end) > 0 ? 1 : 0; // past midnight
    const made = { id: c.id, kind: c.type, title: c.value, color: c.type === 'todo' ? '#2FA67A' : '#5B8DEF', start: c.start, end: c.end, place: c.place, span, on: [c.day], done: false, waiting: true };
    b.items.push(made);
    items.set(c.id, made);
  }
  else if (c.kind === 'drop' && i) { b.items = b.items.filter(x => x !== i); items.delete(c.id); }
  else if (c.kind === 'done' && i?.on.includes(c.day)) {
    const on = c.value === '1', one = c.id + '/' + c.day;
    if (i.on.length === 1) { i.done = on; return; }
    // One day of a repeating to-do goes its own way; the PC makes it an item of its own as well.
    i.on = i.on.filter(d => d !== c.day);
    const own = { ...i, on: [c.day], done: on };
    b.items.push(own);
    items.set(one, own);
  }
  else if (c.kind === 'done' && items.has(c.id + '/' + c.day)) items.get(c.id + '/' + c.day).done = c.value === '1';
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

// ---------------------------------------------------------------- the calendar (books of PC 0.49 and later)

/** Every appearance of the items that touches the days from..to: { item, day, last }, all day ones first, then by time. */
export function occurrences(book, from, to) {
  const list = [];
  for (const item of book.items ?? [])
    for (const day of item.on) {
      if (day > to) continue;
      const last = item.span ? add(day, item.span) : day;
      if (last >= from) list.push({ item, day, last });
    }
  const time = o => o.item.start ? minutes(o.item.start) : -1;
  return list.sort((x, y) => (!!x.item.start - !!y.item.start) || (x.item.start ? (x.day < y.day ? -1 : x.day > y.day ? 1 : 0) : 0) || time(x) - time(y) || x.item.title.localeCompare(y.item.title, 'ko'));
}

/** Over by now: only for what has a time. */
export const isOver = (o, today, at) => !!o.item.start && (o.last < today || (o.last === today && at >= ending(o)));
const ending = o => o.item.end ? (minutes(o.item.end) || 1440) : minutes(o.item.start) + 1;

/** To-dos of days gone by that are not done. */
export const overdue = (book, today) => occurrences(book, '0000', add(today, -1)).filter(o => o.item.kind === 'todo' && !o.item.done && o.last < today && !o.item.readOnly).sort((x, y) => x.day < y.day ? -1 : x.day > y.day ? 1 : 0);

/** The weeks that show a month, Sunday first. */
export function weeksOf(month) {
  const first = month + '-01', start = add(first, -weekday(first)), days = [];
  for (let d = start; d.slice(0, 7) <= month || days.length % 7; d = add(d, 1)) days.push(d);
  return days;
}
export const monthBy = (month, n) => { const d = date(month + '-01'); d.setMonth(d.getMonth() + n); return iso(d).slice(0, 7); };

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
