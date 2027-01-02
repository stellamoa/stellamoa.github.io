// The summary notes written on the PC, to look at. They come already taken apart (PhoneNotes in the PC app), so no Markdown is read here.
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);

export const notesOf = (notes, plan) => notes?.plans?.find(p => p.plan === plan) ?? null;
export const written = mine => mine?.chapters.filter(c => c.id) ?? [];

/** The chapter a study to-do is about; null for a review day, or when its plan has no note at all. */
export const chapterOf = (notes, day) => { const mine = notesOf(notes, day.plan); return mine?.chapters[mine.days?.[day.id]] ?? null; };

const words = line => (line ?? []).map(s => s.text).join('');
/** Every line of a note as plain words. */
const lines = blocks => blocks.flatMap(b => b.kind === 'table' ? b.rows.flat().map(words) : b.kind === 'raw' ? [b.text ?? ''] : b.kind === 'photo' ? [] : [words(b.line)]);

/** The notes some words are in: how many times, and the line around the first. */
export function find(mine, what) {
  what = what.trim().toLowerCase();
  if (!what) return [];
  return written(mine).flatMap(chapter => {
    let count = 0, line = '', at = 0;
    for (const text of lines(chapter.blocks)) {
      const low = text.toLowerCase();
      for (let i = low.indexOf(what); i >= 0; i = low.indexOf(what, i + what.length)) if (!count++) [line, at] = [text.replaceAll('\n', ' '), i];
    }
    if (!count) return chapter.title.toLowerCase().includes(what) ? [{ chapter, count: 0, line: '' }] : [];
    const from = at > 18 ? at - 14 : 0;
    return [{ chapter, count, line: (from ? '…' : '') + line.slice(from, at + what.length + 60), at: at - from + (from ? 1 : 0), long: what.length }];
  });
}

/** A found line with the words marked. */
export const marked = f => esc(f.line.slice(0, f.at)) + `<mark>${esc(f.line.slice(f.at, f.at + f.long))}</mark>` + esc(f.line.slice(f.at + f.long));

/** How many places of a note can be covered: highlighted words, and photos. */
export const places = blocks => { let n = 0; draw(blocks, { place: () => n++, photo: () => '' }); return n; };

/**
 * A note as HTML.
 * @param look.place  Called for each place that can be covered, in reading order.
 * @param look.open   The places that are open; without it nothing is covered.
 * @param look.photo  A photo's HTML, from its file name and its words.
 */
export function draw(blocks, { open = null, photo, place = () => {} }) {
  let n = 0;
  const run = s => { const t = esc(s.text).replaceAll('\n', '<br>'); return s.bold ? `<b>${t}</b>` : t; };
  const line = spans => {
    let html = '';
    for (let i = 0; i < (spans ?? []).length; i++) {
      if (!spans[i].mark) { html += run(spans[i]); continue; }
      let inside = run(spans[i]);
      while (spans[i + 1]?.mark) inside += run(spans[++i]);
      place(n);
      html += open ? cover(n, open.has(n), inside) : `<mark>${inside}</mark>`;
      n++;
    }
    return html;
  };
  return blocks.map(b => {
    const deep = Math.min(Math.max(b.level ?? 0, 0), 6);
    switch (b.kind) {
      case 'heading': { const h = Math.min(Math.max(deep, 1), 3) + 1; return `<h${h}>${line(b.line)}</h${h}>`; }
      case 'bullet': return `<div class="li" style="--l:${deep}"><i aria-hidden="true">${deep % 2 ? '◦' : '•'}</i><p>${line(b.line)}</p></div>`;
      case 'number': return `<div class="li" style="--l:${deep}"><i>${+b.number || 1}.</i><p>${line(b.line)}</p></div>`;
      case 'table': {
        const cell = (c, i, tag) => `<${tag}${b.align?.[i] ? ` style="text-align:${b.align[i] === 'center' ? 'center' : 'end'}"` : ''}>${line(c)}</${tag}>`;
        return `<div class="tb" tabindex="0" role="group" aria-label="표"><table>${b.rows.map((r, y) => `<tr>${r.map((c, i) => cell(c, i, y ? 'td' : 'th')).join('')}</tr>`).join('')}</table></div>`;
      }
      case 'photo': {
        place(n);
        const at = n++;
        return open && !open.has(at) ? `<button class="ph shut" data-c="${at}" aria-label="가려 둔 사진 열기">가려 둔 사진</button>` : photo(b.photo, b.text, open ? at : null);
      }
      case 'rule': return '<hr>';
      case 'raw': return `<pre>${esc(b.text)}</pre>`;
      default: { const t = line(b.line); return t ? `<p${deep ? ` style="margin-left:${deep * 20}px"` : ''}>${t}</p>` : '<p class="gap"></p>'; }
    }
  }).join('');
}

/** Words that stay where they are, in the colour of what covers them. Not a button element: that would not go on to the next line. */
const cover = (n, open, inside) => `<span class="cv" role="button" tabindex="0" data-c="${n}" aria-pressed="${open}"${open ? '' : ' aria-label="가려 둔 말 열기"'}>${inside}</span>`;
