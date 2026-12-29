import { laidOver, waiting, iso, date, add, weekday, monday, progress, tableOn, columnOn, lessons, standing, minutes, counts, daysTo, dday, occurrences, isOver, overdue, weeksOf, monthBy, filled } from './book.js';

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const color = c => /^#[0-9a-f]{6}$/i.test(c) ? c : '#5B8DEF';

// ---------------------------------------------------------------- kept on this phone

const keep = {
  get(key, none = null) { try { return JSON.parse(localStorage.getItem('sm.' + key)) ?? none; } catch { return none; } },
  set(key, value) { try { value == null ? localStorage.removeItem('sm.' + key) : localStorage.setItem('sm.' + key, JSON.stringify(value)); } catch { /* full or not allowed: it goes on without */ } },
};
const device = keep.get('device') ?? crypto.randomUUID().replaceAll('-', '').slice(0, 12);
keep.set('device', device);

// ---------------------------------------------------------------- Google sign-in
// The whole page goes to Google and comes back with a one-hour pass in the address. While Google still knows the account
// this takes a moment and shows nothing (prompt=none), so the pass is renewed when the page is opened. No password comes here.

const SCOPE = 'https://www.googleapis.com/auth/drive.appdata';
const HOME = location.origin + location.pathname;
const pass = () => { const p = keep.get('pass'); return p && p.until > Date.now() ? p.token : null; };

function signIn(prompt) {
  if (!self.STELLA?.clientId) { toast('아직 준비 중이에요. 조금 뒤에 다시 열어 주세요.'); return; }
  const state = crypto.randomUUID(), mail = keep.get('mail');
  keep.set('state', state);
  keep.set('tried', Date.now());
  sessionStorage.setItem('sm.view', view());
  const q = new URLSearchParams({ client_id: STELLA.clientId, redirect_uri: HOME, response_type: 'token', scope: SCOPE, state, include_granted_scopes: 'false' });
  if (prompt) q.set('prompt', prompt);
  if (mail && prompt !== 'select_account') q.set('login_hint', mail);
  location.assign('https://accounts.google.com/o/oauth2/v2/auth?' + q);
}

/** Renews the pass without asking, at most once in five minutes so that it can never go round in circles. */
function renew() {
  if (!keep.get('linked') || keep.get('ask') || pass() || !navigator.onLine || Date.now() - keep.get('tried', 0) < 3e5) return false;
  signIn('none');
  return true;
}

/** Coming back from Google, Chrome on Android can lay the page out as wide as a desktop page, with everything tiny.
 *  Nothing is shown until that is put right, so that the page is not seen small first and then growing. */
function fitWidth() {
  const wide = () => matchMedia('(pointer:coarse)').matches && Math.min(screen.width, screen.height) < 620 && innerWidth > Math.max(screen.width, 320) * 1.3;
  if (!wide()) { sessionStorage.removeItem('sm.wide'); return; }
  const root = document.documentElement, old = document.querySelector('meta[name=viewport]'), fresh = old.cloneNode(), until = Date.now() + 400;
  root.classList.add('fitting');
  old.remove();
  document.head.append(fresh); // read again, this is usually enough
  (function look() {
    if (wide()) {
      if (Date.now() < until) { setTimeout(look, 16); return; }
      if (!sessionStorage.getItem('sm.wide')) {
        sessionStorage.setItem('sm.wide', '1'); // once: with "desktop site" chosen in the browser it stays wide
        location.reload();
        return;
      }
    }
    root.classList.remove('fitting');
  })();
}

let said = null; // what to tell once the page is up
function comeBack() {
  const h = new URLSearchParams(location.hash.slice(1));
  if (!h.has('state')) return;
  const mine = h.get('state') === keep.get('state');
  keep.set('state', null);
  history.replaceState(null, '', HOME + '#' + (sessionStorage.getItem('sm.view') ?? 'today'));
  if (!mine) return;
  if (h.get('access_token') && (h.get('scope') ?? SCOPE).split(' ').includes(SCOPE)) {
    keep.set('pass', { token: h.get('access_token'), until: Date.now() + (+h.get('expires_in') || 3600) * 1000 - 60000 });
    keep.set('linked', true);
    keep.set('ask', null);
    return;
  }
  keep.set('ask', true); // Google wants to see the user first
  if (h.get('access_token')) said = '드라이브 권한을 허용해야 볼 수 있어요. 다시 연결해 주세요.';
  else if (h.get('error') === 'access_denied') said = '연결을 취소했어요.';
}

// ---------------------------------------------------------------- the hidden folder on the Drive

const FILES = 'https://www.googleapis.com/drive/v3/files', UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';
class NeedSignIn extends Error {}

async function ask(url, options = {}) {
  const token = pass();
  if (!token) throw new NeedSignIn();
  const r = await fetch(url, { ...options, cache: 'no-store', signal: AbortSignal.timeout(30000), headers: { ...options.headers, Authorization: 'Bearer ' + token } });
  if (r.status === 401) { keep.set('pass', null); throw new NeedSignIn(); }
  if (!r.ok) {
    const text = await r.text();
    if (r.status === 403 && /insufficient/i.test(text)) { keep.set('pass', null); keep.set('ask', true); throw new NeedSignIn(); }
    throw new Error('HTTP ' + r.status);
  }
  return r;
}

async function put(id, name, body) {
  const edge = 'sm' + crypto.randomUUID(), about = id ? {} : { name, parents: ['appDataFolder'] }, part = (x) => `--${edge}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(x)}\r\n`;
  await ask(UPLOAD + (id ? '/' + encodeURIComponent(id) : '') + '?uploadType=multipart&fields=id', {
    method: id ? 'PATCH' : 'POST', headers: { 'Content-Type': 'multipart/related; boundary=' + edge }, body: part(about) + part(body) + `--${edge}--`,
  });
}

let book = keep.get('book'), tag = keep.get('tag'), noBook = keep.get('nobook', false), busy = false, again = false, trouble = null, checked = 0;
let stranger = null; // the account signed in to, when it is not the one the book kept here came from
const changes = () => keep.get('changes', []);
const left = () => waiting(changes(), book, device);

/** Every file in the hidden folder. Google may give them in pieces, even an empty one first. */
async function list() {
  const q = new URLSearchParams({ spaces: 'appDataFolder', pageSize: '100', orderBy: 'createdTime', fields: 'nextPageToken,files(id,name,version,md5Checksum)' }), files = [];
  do {
    const part = await (await ask(FILES + '?' + q)).json();
    files.push(...part.files ?? []);
    q.set('pageToken', part.nextPageToken ?? '');
  } while (q.get('pageToken'));
  return files;
}

/** Whose Drive the pass is for, asked once for each pass. In a browser with several accounts it can be another one than before. */
async function whose() {
  const p = keep.get('pass');
  if (p && !p.mail) {
    const who = await ask('https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)').then(r => r.json()).catch(e => { if (e instanceof NeedSignIn) throw e; });
    if (!who?.user?.emailAddress) return null; // asked again next time; the rest goes on
    p.mail = who.user.emailAddress;
    keep.set('pass', p);
  }
  return p?.mail ?? null;
}

async function sync() {
  if (busy) { again = true; return; }
  if (!keep.get('linked')) return;
  busy = true;
  mark();
  let drawn = false;
  try {
    const account = await whose(), files = await list();
    const theirs = files.find(f => f.name === 'book.json'), ours = files.find(f => f.name === `phone-${device}.json`);
    const now = theirs ? theirs.id + ':' + (theirs.md5Checksum ?? theirs.version) : null;
    const moved = account && keep.get('mail') && account !== keep.get('mail');
    if (moved && !theirs && book) {
      // Another account, and no PC writes there: what is kept here stays, and nothing is sent to the wrong Drive.
      stranger = account;
      throw new Error('account');
    }
    stranger = null;
    if (moved) keep.set('changes', null); // they were for the other account's PC
    if (account) keep.set('mail', account);
    if (theirs && (now !== tag || !book)) {
      const b = await (await ask(`${FILES}/${encodeURIComponent(theirs.id)}?alt=media`)).json();
      if (b.version > 1) throw new Error('new');
      book = { ...b, days: b.days ?? [], plans: b.plans ?? [], routines: b.routines ?? [] };
      tag = now;
      keep.set('book', book);
      keep.set('tag', tag);
      keep.set('changes', left()); // the rest is in the book now
      drawn = true;
    }
    if (noBook !== !theirs || (noBook && !checked)) { noBook = !theirs; keep.set('nobook', noBook); drawn = true; }
    // Written once more after the PC has taken everything in, to leave the file empty.
    const mine = left(), top = mine.at(-1)?.n ?? 0;
    if (theirs && (mine.length || ours) && (keep.get('sent') !== top || (mine.length && !ours))) {
      await put(ours?.id, `phone-${device}.json`, { device, changes: mine });
      keep.set('sent', top);
    }
    trouble = null;
    checked = Date.now();
  } catch (e) {
    trouble = e instanceof NeedSignIn ? 'sign' : e.message === 'new' ? 'new' : e.message === 'account' ? 'account' : 'net';
    drawn = true;
  }
  busy = false;
  if (trouble === 'sign' && !document.hidden && renew()) return;
  if (drawn) draw(); else mark();
  if (again) { again = false; sync(); }
}

let soon;
function change(...list) {
  let n = Math.max(keep.get('n', 0), book?.seen?.[device] ?? 0);
  const at = new Date().toISOString();
  keep.set('changes', [...changes(), ...list.map(c => ({ ...c, n: ++n, at, today: iso(new Date()) }))]);
  keep.set('n', n);
  draw();
  clearTimeout(soon);
  soon = setTimeout(sync, 1200);
}

// ---------------------------------------------------------------- pictures

const STAR = '<svg viewBox="26 24 202 216" class="star" aria-hidden="true"><g transform="translate(126 143) scale(0.405) translate(-621 -640)"><path d="M727 446C722 470 714 492 702 512" fill="none" stroke="#A9EBC0" stroke-width="26"/><path d="M737 405C752 392 770 386 787 386C808 386 823 399 823 416C823 440 793 456 757 456C742 456 731 454 718 451C679 443 649 425 649 401C649 383 663 371 682 371C704 371 724 386 737 405Z" transform="translate(729 452) scale(1.25) translate(-729 -452)" fill="#A9EBC0"/><path d="M615 452C655 452 684 482 706 508C716 520 725 526 745 529C795 535 852 548 852 603C852 645 812 662 812 694C812 715 828 742 828 775C828 808 804 831 768 831C728 831 696 811 660 811C613 811 575 867 525 867C489 867 470 837 470 797C470 777 471 763 470 751C469 737 464 731 452 723C425 707 390 690 390 651C390 597 462 575 500 558C520 549 525 539 534 520C553 480 576 452 615 452Z" fill="#fff"/><g fill="#3568C9"><ellipse cx="585" cy="668.5" rx="28" ry="42.5" transform="rotate(-8 585 668)"/><ellipse cx="693" cy="647.5" rx="28" ry="42.5" transform="rotate(-8 693 647)"/></g></g></svg>';
const TICK = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="2" y="2" width="20" height="20" rx="6"/><path d="M7 12.5l3.5 3.5L17 8.8"/></svg>';
const YES = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const MORE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5.5v.01M12 12v.01M12 18.5v.01" stroke-width="3"/></svg>';
const DOWN = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9.5l6 6 6-6"/></svg>';
// Fluent UI System Icons (Microsoft, MIT), the same as in the PC app
const ICONS = {
  clock: 'M 10 2 a 8 8 0 1 1 0 16 8 8 0 0 1 0 -16 m 0 1 a 7 7 0 1 0 0 14 7 7 0 0 0 0 -14 m -.5 2 a .5 .5 0 0 1 .5 .41 V 10 h 2.5 a .5 .5 0 0 1 .09 1 H 9.5 a .5 .5 0 0 1 -.5 -.41 V 5.5 c 0 -.28 .22 -.5 .5 -.5',
  dday: 'M 5.92 18 q -.38 0 -.72 -.16 -.35 -.15 -.62 -.42 A 2 2 0 0 1 4 16.08 a 6 6 0 0 1 .5 -2.3 5 5 0 0 1 1.44 -1.88 l 1.82 -1.52 q .18 -.15 .18 -.38 a .5 .5 0 0 0 -.18 -.38 L 5.94 8.09 A 5.3 5.3 0 0 1 4 3.92 q 0 -.38 .16 -.72 .15 -.35 .42 -.62 A 2 2 0 0 1 5.92 2 h 8.16 q .38 0 .72 .16 .35 .15 .62 .42 A 2 2 0 0 1 16 3.92 q 0 1.24 -.5 2.3 a 5 5 0 0 1 -1.44 1.87 l -1.82 1.53 a .5 .5 0 0 0 0 .77 l 1.82 1.5 A 5.4 5.4 0 0 1 16 16.09 q 0 .38 -.16 .72 -.15 .35 -.42 .62 a 2 2 0 0 1 -1.34 .58 z m 8.12 -1 a 1 1 0 0 0 .68 -.28 q .15 -.15 .2 -.3 .06 -.18 .08 -.38 a 4.3 4.3 0 0 0 -1.58 -3.37 l -1.82 -1.52 a 1.5 1.5 0 0 1 -.54 -1.15 1.5 1.5 0 0 1 .54 -1.16 l 1.82 -1.51 A 4.3 4.3 0 0 0 15 3.96 a 1 1 0 0 0 -.28 -.68 1 1 0 0 0 -.3 -.2 q -.17 -.06 -.38 -.08 H 5.96 a 1 1 0 0 0 -.37 .07 1 1 0 0 0 -.3 .21 q -.15 .15 -.21 .3 -.07 .18 -.08 .38 a 4.5 4.5 0 0 0 .9 2.67 q .3 .37 .68 .7 L 8.4 8.84 q .25 .21 .4 .52 a 1.5 1.5 0 0 1 -.4 1.79 l -1.82 1.52 A 4.3 4.3 0 0 0 5 16.04 q 0 .2 .07 .37 .08 .18 .21 .3 .15 .14 .3 .21 .18 .07 .38 .08 z',
  next: 'M 7.65 4.15 c .2 -.2 .5 -.2 .7 0 l 5.49 5.46 c .21 .22 .21 .57 0 .78 l -5.49 5.47 a .5 .5 0 0 1 -.7 -.71 L 12.8 10 7.65 4.85 a .5 .5 0 0 1 0 -.7',
  birthday: 'M 10 2 c -.77 0 -1.28 .53 -1.57 1.02 -.3 .5 -.45 1.07 -.47 1.44 -.04 .74 .07 1.39 .44 1.86 .38 .49 .96 .67 1.6 .67 s 1.22 -.2 1.6 -.7 c .37 -.47 .49 -1.11 .44 -1.83 a 4 4 0 0 0 -.47 -1.43 C 11.28 2.55 10.77 2 10 2 M 8.96 4.51 c 0 -.2 .11 -.63 .33 -.99 q .34 -.55 .7 -.54 .38 -.01 .72 .55 c .21 .37 .32 .8 .33 .98 .04 .6 -.07 .96 -.23 1.16 -.14 .18 -.38 .31 -.81 .31 -.45 0 -.69 -.12 -.82 -.3 -.15 -.18 -.26 -.54 -.22 -1.17 M 5 8 a 2 2 0 0 0 -2 2 v 6 h -.5 a .5 .5 0 0 0 0 1 h 15 a .5 .5 0 0 0 0 -1 H 17 v -6 a 2 2 0 0 0 -2 -2 z m 11 8 H 4 v -3.88 l 1.54 1.38 a 2 2 0 0 0 2.83 -.16 l .88 -1 a 1 1 0 0 1 1.5 0 l .88 1 a 2 2 0 0 0 2.83 .16 L 16 12.12 z m 0 -5.22 -2.21 1.97 a 1 1 0 0 1 -1.42 -.08 l -.87 -.99 a 2 2 0 0 0 -3 0 l -.87 1 a 1 1 0 0 1 -1.42 .07 L 4 10.78 V 10 a 1 1 0 0 1 1 -1 h 10 a 1 1 0 0 1 1 1 z',
  wedding: 'M 7.88 1.88 a 3 3 0 0 1 4.24 0 l 6 6 a 3 3 0 0 1 0 4.24 l -6 6 a 3 3 0 0 1 -4.24 0 l -6 -6 a 3 3 0 0 1 0 -4.24 z m 3.53 .7 a 2 2 0 0 0 -2.83 0 l -6 6 a 2 2 0 0 0 0 2.83 l 6 6 a 2 2 0 0 0 2.83 0 l 6 -6 a 2 2 0 0 0 0 -2.83 z',
  couple: 'm 10.5 16.8 6.24 -6.3 a 4.4 4.4 0 0 0 -.02 -6.19 4.3 4.3 0 0 0 -6.13 -.01 l -.6 .6 -.6 -.61 -.1 -.1 a 4.3 4.3 0 0 0 -6.03 .08 4.4 4.4 0 0 0 .02 6.2 l 6.27 6.33 c .26 .27 .69 .27 .95 0 M 11.3 5 a 3.3 3.3 0 0 1 4.71 .02 3.4 3.4 0 0 1 .02 4.78 l -6 6.06 -6.04 -6.1 a 3.4 3.4 0 0 1 -.02 -4.78 3.3 3.3 0 0 1 4.7 .01 l .97 .97 c .2 .2 .51 .2 .7 0 z',
  memorial: 'M 16 8 c 0 1.78 -.77 3.37 -2 4.47 v 5.03 a .5 .5 0 0 1 -.75 .43 L 10 16.08 l -3.25 1.85 A .5 .5 0 0 1 6 17.5 v -5.03 A 5.98 5.98 0 0 1 10 2 a 6 6 0 0 1 6 6 m -6 6 c -1.1 0 -2.12 -.3 -3 -.8 v 3.44 l 2.75 -1.57 a .5 .5 0 0 1 .5 0 L 13 16.64 V 13.2 c -.88 .5 -1.9 .8 -3 .8 m 0 -1 a 5 5 0 1 0 0 -10 5 5 0 0 0 0 10',
  work: 'M 11.25 2 c .97 0 1.75 .78 1.75 1.75 V 5 h 2 a 3 3 0 0 1 3 3 v 6 a 3 3 0 0 1 -3 3 H 5 a 3 3 0 0 1 -3 -2.85 V 8 a 3 3 0 0 1 3 -3 h 2 V 3.75 C 7 2.78 7.78 2 8.75 2 z M 17 11.23 c -.53 .48 -1.23 .77 -2 .77 h -4 v .5 a .5 .5 0 0 1 -.5 .5 h -1 a .5 .5 0 0 1 -.5 -.5 V 12 H 5 c -.77 0 -1.47 -.3 -2 -.77 V 14 l .01 .2 A 2 2 0 0 0 5 16 h 10 a 2 2 0 0 0 2 -2 z M 5 6 a 2 2 0 0 0 -2 2 v 1 c 0 1.1 .9 2 2 2 h 4 v -.5 c 0 -.28 .22 -.5 .5 -.5 h 1 c .28 0 .5 .22 .5 .5 v .5 h 4 a 2 2 0 0 0 2 -2 V 8 a 2 2 0 0 0 -2 -2 z m 3.75 -3 a .75 .75 0 0 0 -.75 .75 V 5 h 4 V 3.75 a .75 .75 0 0 0 -.75 -.75 z',
  other: 'M 7.4 12.8 a 1.04 1.04 0 0 0 1.59 -.51 l .45 -1.37 a 2.3 2.3 0 0 1 1.47 -1.48 l 1.4 -.45 A 1.04 1.04 0 0 0 12.25 7 l -1.37 -.45 A 2.3 2.3 0 0 1 9.4 5.08 L 8.95 3.7 a 1 1 0 0 0 -.82 -.68 1.04 1.04 0 0 0 -1.15 .7 l -.46 1.4 a 2.3 2.3 0 0 1 -1.44 1.45 L 3.7 7 a 1.04 1.04 0 0 0 .02 1.97 l 1.37 .45 a 2.3 2.3 0 0 1 1.48 1.48 l .46 1.4 q .1 .3 .38 .5 m .08 -7.4 .53 -1.38 .44 1.37 a 3.3 3.3 0 0 0 2.12 2.12 l 1.4 .53 -1.38 .45 a 3.3 3.3 0 0 0 -2.11 2.11 l -.53 1.38 -.45 -1.38 a 3.3 3.3 0 0 0 -2.1 -2.12 L 4 7.96 5.4 7.5 a 3.4 3.4 0 0 0 2.08 -2.12 m 6.06 11.45 a .8 .8 0 0 0 1.22 -.4 l .25 -.76 a 1.1 1.1 0 0 1 .68 -.68 l .77 -.25 a .8 .8 0 0 0 -.02 -1.52 l -.77 -.25 a 1.1 1.1 0 0 1 -.68 -.68 l -.25 -.77 a .8 .8 0 0 0 -1.52 .01 l -.24 .76 a 1.1 1.1 0 0 1 -.67 .68 l -.77 .25 a .8 .8 0 0 0 0 1.52 l .77 .25 a 1.1 1.1 0 0 1 .68 .68 l .25 .77 q .09 .25 .3 .4 m -.92 -2.8 -.18 -.05 .19 -.06 a 2.1 2.1 0 0 0 1.3 -1.32 l .06 -.18 .05 .18 a 2 2 0 0 0 1.32 1.32 l .2 .06 -.18 .06 a 2 2 0 0 0 -1.32 1.32 l -.06 .18 -.06 -.18 a 2 2 0 0 0 -1.32 -1.32',
};
const PLUS = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5.5v13M5.5 12h13"/></svg>';
const icon = (kind, c = 'ic') => `<svg class="${c}" viewBox="0 0 20 20" aria-hidden="true"><path d="${ICONS[kind] ?? ICONS.other}"/></svg>`;
const TABS = [['today', '오늘', 'M5 6.5h14v13H5zM8.5 4v4M15.5 4v4M9 13.5l2.2 2.2 4-4.2'], ['plans', '학습 계획', 'M12 5L2.5 9.5 12 14l9.5-4.5zM6.5 11.6v4.6c3 2.6 8 2.6 11 0v-4.6M21.5 9.5v5'], ['routine', '루틴', 'M4 11V9.5A3.5 3.5 0 0 1 7.5 6H19M16 3l3 3-3 3M20 13v1.5a3.5 3.5 0 0 1-3.5 3.5H5M8 21l-3-3 3-3']];

// ---------------------------------------------------------------- the screens

const W = '일월화수목금토', md = s => { const d = date(s); return `${d.getMonth() + 1}월 ${d.getDate()}일`; };
let now = iso(new Date()), sel = now, b = null; // b: the book with this phone's changes on it
let late = false, lateTodo = false, month = null /* the month laid open, 2026-12 */, openWeek = null, openSet = null, cheered = keep.get('cheered');

const view = () => { const h = location.hash.slice(1); return /^plan-\d+$/.test(h) || ['plans', 'routine', 'timetable', 'dday'].includes(h) ? h : 'today'; };
const planOf = d => b.plans.find(p => p.id === d.plan);
const studyOn = s => b.days.filter(d => d.day === s && planOf(d));
const routinesOn = s => b.days.filter(d => d.day === s && d.steps);
const behind = () => b.days.filter(d => d.day < now && !d.done && planOf(d)).sort((x, y) => x.day < y.day ? -1 : 1);

const box = (key, on, c, title, sub) => `<button class="chk" role="checkbox" aria-checked="${!!on}" data-k="${esc(key)}" style="--c:${color(c)}">${TICK}<span><b>${title}</b>${sub ? `<small>${sub}</small>` : ''}</span></button>`;
const row = (d, day, name = true) => { const p = planOf(d); return `<div class="row">${box(d.id, d.done, p.color, esc(d.title), [name && p.name, day && `${md(d.day)} ${W[weekday(d.day)]}`, d.where].filter(Boolean).map(esc).join(' · '))}<button class="more" data-m="${esc(d.id)}" aria-label="${esc(d.title)} 날짜 옮기기">${MORE}</button></div>`; };
const head = (title, sub, more = '') => `<header>${STAR}<button class="sync" id="sync" data-a="account"><i></i><span></span>${DOWN}</button><button class="help" data-a="guide" aria-label="쓰는 법 보기"><span>?</span></button><h1>${title}</h1><p>${sub}</p>${more}</header>${need()}`;
const need = () => trouble === 'sign' ? '<section><div class="box bar-need"><span>Google에 다시 연결하면 PC와 맞춰요. 체크한 것은 이 휴대폰에 남아 있어요.</span><button class="btn" data-a="sign">연결</button></div></section>'
  : trouble === 'new' ? '<section><div class="box bar-need"><span>PC의 앱이 더 새로워요. 이 화면을 새로 고쳐 주세요.</span><button class="btn" data-a="reload">새로 고침</button></div></section>'
  : trouble === 'account' ? `<section><div class="box bar-need"><span>다른 Google 계정(${esc(stranger)})으로 연결되어 있어요. ${esc(keep.get('mail'))} 계정으로 다시 연결해 주세요.</span><button class="btn" data-a="other">연결</button></div></section>`
  : noBook && checked ? `<section><div class="box bar-need"><span>${keep.get('pass')?.mail ? esc(keep.get('pass').mail) + ' 계정에 ' : ''}PC에서 올린 내용이 없어요. PC에서 이 계정의 휴대폰 화면이 켜져 있는지 확인해 주세요.</span><button class="btn" data-a="other">다른 계정</button></div></section>` : '';
const share = s => { const a = [...studyOn(s), ...routinesOn(s), ...todosOn(s).map(o => o.item)]; return a.length ? a.filter(d => d.done).length / a.length : 0; };

function logRow(p) {
  const g = progress(b, p, now);
  return `<form class="log" data-log="${esc(p.id)}"><label for="log-${esc(p.id)}"><b style="font-weight:600">${esc(p.name)}</b><small style="display:block;font-size:14px;color:var(--sub)">${p.log.read ? `${p.log.read}${esc(p.unit)}까지 했어요` : '아직 적은 것이 없어요'}${g.all ? ` · 전체 ${g.all}${esc(p.unit)}` : ''}</small></label><input id="log-${esc(p.id)}" inputmode="numeric" autocomplete="off" placeholder="${esc(p.unit)}" aria-label="오늘 한 데까지"><button class="btn">적기</button></form>`;
}

/** Shown until it is put away, once on each phone; the ? in the corner shows it again on any screen. */
const HOWTO = `<dl>
  <div><dt><span class="like">PC와 같아요${DOWN}</span></dt><dd>맨 위의 이 단추를 누르면 바로 맞추거나 연결을 끊을 수 있어요.</dd></div>
  <div><dt>${MORE}</dt><dd>공부 옆의 점 세 개를 누르면 다른 날로 옮겨요.</dd></div>
  <div><dt>${TICK}</dt><dd>체크한 것은 PC에서 스텔라 모아가 켜져 있을 때 PC에도 반영돼요.</dd></div>
</dl>`;
const back = '<button data-go="today" aria-label="오늘로 돌아가기" style="padding-inline-end:10px;height:44px">‹</button>';

const clock = () => { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); };
const lasts = n => n < 60 ? `${n}분` : `${Math.floor(n / 60)}시간${n % 60 ? ` ${n % 60}분` : ''}`;
/** Where the timetable stands: what is on now, how long, and what comes next. Null without a timetable. */
function lesson() {
  const t = tableOn(b, now);
  if (!t || !t.columns.some(c => c.subjects.some(Boolean))) return null;
  const at = clock(), s = standing(t, now, at), next = s.next && `다음은 ${s.next.from + 1}교시 ${s.next.name}`;
  if (s.now) return [`지금 ${s.period + 1}교시 ${s.now.name}`, `${lasts(minutes(s.now.end) - at)} 남았어요`, next];
  if (s.meal && s.next) return [`${s.meal.name} 시간`, `${lasts(minutes(s.meal.end) - at)} 남았어요`, next];
  if (s.next) return [`다음 ${s.next.from + 1}교시 ${s.next.name}`, `${s.next.start}에 시작해요 · ${lasts(minutes(s.next.start) - at)} 뒤`];
  const day = add(now, 1), after = tableOn(b, day), first = after && lessons(after, columnOn(after, day))[0];
  return [s.list.length ? '오늘 수업이 끝났어요' : '오늘은 수업이 없어요', first ? `내일은 ${first.start} ${first.name}부터 있어요` : '내일은 수업이 없어요'];
}

/** At the top of today: the timetable and the nearest days counted down to, each in a line that opens the whole. */
function peek() {
  const l = lesson(), c = counts(b, now), line = (go, kind, title, sub) => `<button class="go" data-go="${go}">${icon(kind)}<span><b>${esc(title)}</b>${sub ? `<small>${esc(sub)}</small>` : ''}</span>${icon('next', 'ch')}</button>`;
  const name = c => `${c.title} ${dday(c.day, now)}`;
  return l || c.length ? `<section><div class="box">${l ? line('timetable', 'clock', l[0], l.slice(1).filter(Boolean).join(' · ')) : ''}${c.length ? line('dday', 'dday', name(c[0]), c.slice(1, 3).map(name).join(' · ')) : ''}</div></section>` : '';
}

function timetable() {
  const t = tableOn(b, now), l = lesson();
  if (!t || !l) return head(back + '시간표', '') + '<section><p class="none">PC에서 시간표를 채우면 여기에 나와요.</p></section>';
  const at = clock(), s = standing(t, now, at), n = t.columns.length, colors = new Map(Object.entries(t.colors ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
  const rows = [], heights = ['30px']; // the grid row of each period; a meal takes a thin one of its own
  let cells = '';
  t.periods.forEach((p, i) => {
    rows[i] = heights.push('minmax(58px,auto)');
    cells += `<span class="p" style="grid-area:${rows[i]}/1"><b>${i + 1}</b>${esc(p.start)}</span>`;
    if (p.meal && t.periods[i + 1]) cells += `<span class="m" style="grid-row:${heights.push('22px')}">${esc(p.meal)} ${esc(p.end)}~${esc(t.periods[i + 1].start)}</span>`;
  });
  t.columns.forEach((c, i) => {
    const mine = c.days.includes(weekday(now));
    cells += `<span class="h ${mine ? 'now' : ''}" style="grid-area:1/${i + 2}">${esc(c.label)}</span>`;
    for (const x of lessons(t, c)) {
      const on = mine && s.now?.from === x.from;
      cells += `<span class="c ${mine ? 'd' : ''} ${on ? 'on' : ''}" style="--c:${color(colors.get(x.name.toLowerCase()))};grid-area:${rows[x.from]}/${i + 2}/span ${x.to - x.from + 1}"><b>${esc(x.name)}</b>${x.to > x.from ? `<small>${n > 5 ? '~' + esc(x.end) : esc(x.end) + '까지'}</small>` : ''}${on ? '<span class="sr">지금</span>' : ''}</span>`;
    }
  });
  return head(back + '시간표', esc(l.slice(0, 2).join(' · ')))
    + `<section class="wide"><div class="t"><h2>${esc(t.name)}</h2><span>한 교시 ${+t.lesson}분</span></div><div class="box tt" style="grid-template-columns:30px repeat(${n},minmax(0,1fr));grid-template-rows:${heights.join(' ')}">${cells}</div><p class="hint">고치는 것은 PC에서 해요.</p></section>`;
}

function ddays() {
  const all = counts(b, now), first = all[0], left = first && daysTo(first.day, now);
  const list = (title, some) => some.length ? `<section><div class="t"><h2>${title}</h2></div><div class="box">${some.map(c => `<div class="go">${icon(c.kind ?? 'dday')}<span><b>${esc(c.title)}</b><small>${[(daysTo(c.day, now) > 300 ? +c.day.slice(0, 4) + '년 ' : '') + `${md(c.day)} ${W[weekday(c.day)]}요일`, c.lunar && '음력', c.years > 0 && `${+c.years}주년`].filter(Boolean).join(' · ')}</small></span><span class="n">${dday(c.day, now)}</span></div>`).join('')}</div></section>` : '';
  return head(back + 'D-Day·기념일', !first ? '' : left > 0 ? `${esc(first.title)}까지 ${left}일 남았어요` : left === 0 ? `오늘 · ${esc(first.title)}` : `${esc(first.title)} ${dday(first.day, now)}`)
    + list('D-Day', all.filter(c => !c.kind)) + list('기념일', all.filter(c => c.kind))
    + `<section style="padding-top:0"><p class="hint">${all.length ? '더하거나 고치는 것은 PC에서 해요.' : 'PC에서 D-Day나 기념일을 넣으면 여기에 나와요.'}</p></section>`;
}

const guide = () => keep.get('guide') || !(b.plans.length || b.routines.length) ? '' : `<section><div class="box guide"><h2>처음이라면 이것만 알아 두세요</h2>${HOWTO}<button class="btn" data-a="known">알겠어요</button></div></section>`;

// ---- events and to-dos
const itemsOn = s => occurrences(b, s, s);
const eventsOn = s => itemsOn(s).filter(o => o.item.kind !== 'todo');
const todosOn = s => itemsOn(s).filter(o => o.item.kind === 'todo');
/** One appearance on the screen; what was changed here may still go by the repeating item it came from. */
const keyOf = o => `${o.item.id}@${o.day}@${o.item.was ?? ''}`;
const title = o => esc(o.item.title || '제목 없음');
const span = o => `${md(o.day)}~${o.last.slice(0, 7) === o.day.slice(0, 7) ? `${date(o.last).getDate()}일` : md(o.last)}`;

function event(o) {
  const i = o.item, first = sel === o.day, last = sel === o.last, [from, to] = !i.start || (!first && !last) ? ['종일', ''] : first ? [i.start, last ? i.end ?? '' : ''] : ['', i.end];
  const sub = [o.last > o.day && span(o), i.place].filter(Boolean).map(esc).join(' · ');
  return `<button class="ev ${isOver(o, now, clock()) ? 'past' : ''}" data-e="${esc(keyOf(o))}" style="--c:${color(i.color)}"><time>${from ? `<b>${esc(from)}</b>` : ''}${to ? `${from ? '' : '~'}${esc(to)}` : ''}</time><i></i><span><strong>${title(o)}</strong>${sub ? `<small>${sub}</small>` : ''}</span>${icon('next', 'ch')}</button>`;
}

function todo(o, day) {
  const i = o.item, sub = [day && `${md(o.day)} ${W[weekday(o.day)]}`, i.start && (i.end ? `${i.start}~${i.end}` : `${i.start}까지`), i.place, (i.note ?? '').split('\n')[0]].filter(Boolean).map(esc).join(' · ');
  const tick = i.readOnly ? `<div class="chk">${TICK}<span><b>${title(o)}</b>${sub ? `<small>${sub}</small>` : ''}</span></div>` : box(keyOf(o), i.done, i.color, title(o), sub);
  return `<div class="row todo">${tick}<button class="more" data-e="${esc(keyOf(o))}" aria-label="${title(o)} 자세히 보기">${icon('next', 'ch')}</button></div>`;
}

const plus = (kind, what) => inRange(sel) ? `<button class="plus" data-n="${kind}" aria-label="${what} 추가">${PLUS}</button>` : '';
const inRange = s => s >= b.from && s <= b.until;

/** The day's events and to-dos. Nothing with a book of an older PC, which could not take in what is added either. */
function agenda() {
  if (!b.items) return '';
  const e = eventsOn(sel), t = todosOn(sel), l = sel === now ? overdue(b, now).slice(0, 50) : [], done = t.filter(o => o.item.done).length;
  const none = inRange(sel) ? '없어요' : '이 날은 PC에서 볼 수 있어요';
  return `<section><div class="t has"><h2>일정</h2><span>${e.length ? `${e.length}개` : none}</span>${plus('event', '일정')}</div>${e.length ? `<div class="box">${e.map(event).join('')}</div>` : ''}</section>`
    + `<section><div class="t has"><h2>할 일</h2><span>${t.length ? `${done}/${t.length}` : none}</span>${plus('todo', '할 일')}</div>${t.length || l.length ? `<div class="box">${l.length ? `<button class="late" data-a="lateTodo" aria-expanded="${lateTodo}"><span>밀린 할 일 ${l.length}개</span><span>${lateTodo ? '접기' : '보기'}</span></button>${lateTodo ? l.map(o => todo(o, true)).join('') : ''}` : ''}${t.map(o => todo(o)).join('')}</div>` : ''}</section>`;
}

/** A whole month: up to three things a day as dots, the holidays in red. */
function monthly() {
  const days = weeksOf(month), all = occurrences(b, days[0], days.at(-1)), [y, m] = month.split('-');
  const cells = days.map(s => {
    const here = all.filter(o => o.day <= s && o.last >= s && !(o.item.kind === 'todo' && o.item.done)), free = b.holidays?.[s], say = [md(s), s === now && '오늘', free, here.length && `${here.length}개`].filter(Boolean).join(', ');
    return `<button data-d="${s}" aria-pressed="${s === sel}" aria-label="${esc(say)}" class="${s === now ? 'now ' : ''}${s.slice(0, 7) !== month ? 'out ' : ''}${free || !weekday(s) ? 'free' : ''}"><b>${date(s).getDate()}</b><span>${here.slice(0, 3).map(o => `<i style="--c:${color(o.item.color)}"></i>`).join('')}${here.length > 3 ? '<em>+</em>' : ''}</span></button>`;
  }).join('');
  const step = (n, what, c) => { const to = monthBy(month, n); return `<button data-j="${to}" class="${c}" aria-label="${what}" ${to < b.from.slice(0, 7) || to > b.until.slice(0, 7) ? 'disabled' : ''}>${icon('next')}</button>`; };
  return `<section><div class="box month"><div class="top">${step(-1, '지난 달', 'prev')}<h2>${y}년 ${+m}월</h2>${sel === now && month === now.slice(0, 7) ? '' : `<button class="home" data-d="${now}">오늘로</button>`}${step(1, '다음 달', 'next')}</div><div class="days">${[...W].map(w => `<span>${w}</span>`).join('')}${cells}</div></div></section>`;
}

function today() {
  const a = studyOn(sel), l = behind(), done = a.filter(d => d.done).length, start = add(sel, -weekday(sel)), logs = sel === now ? b.plans.filter(p => p.log) : [];
  const days = [0, 1, 2, 3, 4, 5, 6].map(i => { const s = add(start, i); return `<button data-d="${s}" aria-pressed="${s === sel}" class="${s === now ? 'now' : ''}" aria-label="${md(s)}">${W[i]}<b>${date(s).getDate()}</b><u><i style="width:${share(s) * 100}%"></i></u></button>`; }).join('');
  const rests = b.plans.flatMap(p => (p.rests ?? []).filter(r => r.day === sel).map(r => `${p.name} · ${r.text}`));
  const name = `${md(sel)} ${W[weekday(sel)]}요일`, e = b.items ? eventsOn(sel).length : 0, t = b.items ? todosOn(sel).length : 0, free = b.holidays?.[sel];
  const sub = b.items ? [free, e && `일정 ${e}개`, t && `할 일 ${t}개`, a.length && `공부 ${a.length}개`].filter(Boolean).join(' · ') || '비어 있는 날이에요' : a.length ? `공부 ${a.length}개 중 ${done}개 했어요` : '공부가 없는 날이에요';
  if (!b.items) month = null;
  const home = sel === now ? '' : `<button data-d="${now}">오늘로</button>`;
  return head(b.items ? `<button class="pick" data-a="month" aria-expanded="${!!month}" aria-label="${name}, 한 달 달력 ${month ? '접기' : '펼치기'}">${name}${DOWN}</button>` : name, esc(sub),
    month ? '' : `<div class="week">${days}</div><div class="nav"><button data-d="${add(sel, -7)}">‹ 지난 주</button>${home}<button data-d="${add(sel, 7)}">다음 주 ›</button></div>`)
    + (month ? monthly() : '')
    + guide()
    + (sel === now ? peek() : '')
    + agenda()
    + (sel === now && l.length ? `<section><div class="box"><button class="late" data-a="late" aria-expanded="${late}"><span>밀린 공부 ${l.length}개</span><span>${late ? '접기' : '보기'}</span></button>${late ? l.map(d => row(d, true)).join('') + '<div class="row" style="padding:12px 14px"><button class="btn q" data-a="pull" style="width:100%">모두 오늘로 옮기기</button></div>' : ''}</div></section>` : '')
    + (b.plans.length ? `<section><div class="t"><h2>공부</h2>${a.length ? `<span>${done}/${a.length}</span>` : ''}</div><div class="box">${a.map(d => row(d)).join('') + logs.map(logRow).join('') || `<p class="none">${rests.length ? esc(rests.join(', ')) : '이 날은 진도가 없어요.'}</p>`}</div></section>` : '')
    + routinesOn(sel).map(d => { const r = b.routines.find(r => r.id === d.plan), ex = r?.sets[d.set]?.exercises ?? []; return `<section><div class="t"><h2>${esc(d.title)}</h2><span>${d.steps.filter(Boolean).length}/${d.steps.length}</span></div><div class="box">${ex.map((e, i) => `<div class="row">${box(d.id + '/' + i, d.steps[i], r.color, `${esc(e.name)}${e.amount ? ` <span style="font-weight:400">${esc(e.amount)}</span>` : ''}`, esc(e.note))}</div>`).join('')}</div></section>`; }).join('')
    + (b.routines.length && !routinesOn(sel).length ? '<section><div class="t"><h2>루틴</h2></div><div class="box"><p class="none">이 날은 루틴이 없어요.</p></div></section>' : '')
    + (!b.plans.length && !b.routines.length && !b.items && !lesson() && !counts(b, now).length ? '<section><p class="none">PC에서 받은 학습 계획과 루틴이 없어요. PC에 있는데 여기에 안 보이면, 그 계획의 "달력에 보이기"가 켜져 있는지 봐 주세요.</p></section>' : '');
}

const bar = (g, c) => g.all ? `<div class="bar" style="--c:${color(c)}"><i style="width:${g.read / g.all * 100}%"></i>${g.due == null ? '' : `<u style="left:${Math.min(99.5, g.due / g.all * 100)}%"></u>`}</div>` : '';
const pace = g => g.late ? `밀린 공부 ${g.late}개${g.latePages ? ` · ${g.latePages}${esc(g.unit)}` : ''}` : g.all && g.read >= g.all ? '다 끝냈어요' : g.due == null ? '' : '계획대로 가고 있어요';
const stage = p => (p.stages ?? []).find(s => now >= s.start && now <= (s.end ?? s.start))?.name ?? (p.round > 1 ? `${p.round}회독` : '');

function plans() {
  const groups = Map.groupBy ? Map.groupBy(b.plans, p => p.folder ?? '') : b.plans.reduce((m, p) => m.set(p.folder ?? '', [...m.get(p.folder ?? '') ?? [], p]), new Map());
  const card = p => { const g = progress(b, p, now); return `<button class="plan" data-go="plan-${b.plans.indexOf(p) + 1}" style="--c:${color(p.color)}"><div class="pl"><h3><i class="dot"></i>${esc(p.name)}</h3><span class="big">${g.all ? Math.round(g.read / g.all * 100) + '%' : ''}</span></div>${bar(g, p.color)}<div class="pl"><span>${g.read}${g.all ? ` / ${g.all}` : ''}${esc(g.unit)}</span><span>${g.end ? md(g.end) + '까지' : ''}</span></div><p style="margin-top:4px;${g.late ? 'color:var(--red)' : ''}">${pace(g)}</p></button>`; };
  return head('학습 계획', b.plans.length ? `${b.plans.length}개를 하고 있어요` : '아직 계획이 없어요')
    + `<section>${[...groups].map(([f, list]) => (f ? `<h4>${esc(f)}</h4>` : groups.size > 1 ? '<h4>폴더 없음</h4>' : '') + `<div class="box">${list.map(card).join('')}</div>`).join('')}${b.plans.length ? '<p class="hint">세로선은 어제까지 했어야 할 곳이에요. 누르면 날짜별 진도가 나와요.</p>' : '<p class="none">PC에서 학습 계획을 만들면 여기에 나와요.</p>'}</section>`;
}

function plan(i) {
  const p = b.plans[i];
  if (!p) return plans();
  const g = progress(b, p, now), all = [...g.rows, ...(p.rests ?? []).map(r => ({ rest: r.text, day: r.day }))].sort((x, y) => x.day < y.day ? -1 : x.day > y.day ? 1 : 0), weeks = new Map();
  for (const d of all) weeks.set(monday(d.day), [...weeks.get(monday(d.day)) ?? [], d]);
  openWeek ??= weeks.has(monday(now)) ? monday(now) : [...weeks.keys()].find(w => w > now) ?? [...weeks.keys()].at(-1);
  const minutes = (p.steps ?? []).reduce((n, s) => n + s.minutes, 0);
  return head(`<button data-go="plans" aria-label="학습 계획으로 돌아가기" style="padding-inline-end:10px;height:44px">‹</button>${esc(p.name)}`, esc(p.book ?? ''))
    + `<section><div class="box" style="padding:16px"><div class="pl"><span class="big">${g.read}${esc(g.unit)}</span><span>${g.all ? `전체 ${g.all}${esc(g.unit)}` : ''}</span></div>${bar(g, p.color)}<p style="font-size:14px;color:var(--sub)">${[esc(stage(p)), g.end && md(g.end) + '까지', pace(g)].filter(Boolean).join(' · ')}</p></div></section>`
    + (p.log ? `<section><div class="box">${logRow(p)}</div></section>` : `<section><div class="t"><h2>날짜별 진도</h2></div>${[...weeks].map(([w, list], n) => { const real = list.filter(d => !d.rest); return `<div class="box" style="margin-bottom:8px"><button class="wk" data-w="${w}" aria-expanded="${openWeek === w}">${n + 1}주차 ${md(list[0].day)}~<span>${real.filter(d => d.done).length}/${real.length}</span></button>${openWeek === w ? list.map(d => d.rest ? `<div class="row none">${md(d.day)} · ${esc(d.rest)}</div>` : row(d, true, false)).join('') : ''}</div>`; }).join('')}</section>`)
    + (minutes ? `<section><div class="t"><h2>하루 공부법</h2><span>${minutes}분</span></div><div class="box steps">${p.steps.map(s => `<div><b>${+s.minutes}분</b><span>${esc(s.text)}</span></div>`).join('')}</div></section>` : '');
}

function routine() {
  const m = monday(now), seven = [0, 1, 2, 3, 4, 5, 6];
  const days = r => new Map(b.days.filter(d => d.plan === r.id).map(d => [d.day, d]));
  const week = (r, from) => { const have = days(r); return seven.map(i => { const s = add(from, i), d = have.get(s); return d ? `<i class="${d.done ? 'y' : ''} ${s === now ? 'n' : ''}" role="img" aria-label="${md(s)} ${d.done ? '했음' : '아직'}">${d.done ? YES : ''}</i>` : '<i class="off"></i>'; }).join(''); };
  const inWeek = b.days.filter(d => d.steps && d.day >= m && d.day <= add(m, 6));
  return head(b.routines.length === 1 ? esc(b.routines[0].name) : '루틴', inWeek.length ? `이번 주 ${inWeek.length}번 중 ${inWeek.filter(d => d.done).length}번 했어요` : '이번 주에는 루틴이 없어요')
    + b.routines.map(r => `<section>${b.routines.length > 1 || r.paused ? `<div class="t"><h2>${esc(r.name)}</h2>${r.paused ? '<span>쉬는 중</span>' : ''}</div>` : ''}<div class="box grid" style="--c:${color(r.color)}"><span></span>${seven.map(i => `<b>${W[(i + 1) % 7]}</b>`).join('')}<span>지난 주</span>${week(r, add(m, -7))}<span>이번 주</span>${week(r, m)}</div></section><section><div class="t"><h2>요일별 내용</h2></div>${r.sets.map((q, i) => { const key = r.id + i, open = (openSet ?? (q.days.includes(weekday(now)) ? key : null)) === key; return `<div class="box" style="margin-bottom:8px"><button class="wk" data-s="${esc(key)}" aria-expanded="${open}">${[...q.days].sort((x, y) => (x + 6) % 7 - (y + 6) % 7).map(d => W[d]).join('·')}${q.title ? ' · ' + esc(q.title) : ''}<span>${q.exercises.length}종목</span></button>${open ? q.exercises.map(e => `<div class="ex" style="padding-left:14px"><b style="font-weight:600">${esc(e.name)}</b> ${esc(e.amount)}<small>${esc(e.note)}</small></div>`).join('') : ''}</div>`; }).join('')}</section>`).join('')
    + `<section style="padding-top:0"><p class="hint">${b.routines.length ? '종목 체크는 "오늘" 화면에서 해요. 못 한 날은 쌓이지 않아요.' : 'PC에서 루틴을 만들면 여기에 나와요.'}</p></section>`;
}

function hello() {
  const linked = keep.get('linked') && trouble !== 'sign';
  const steps = '<ol><li>PC의 스텔라 모아에서 <b>계정·동기화</b>를 열어요.</li><li>Google 계정 아래의 <b>휴대폰 화면 켜기</b>를 눌러요.</li><li>여기로 돌아오면 계획과 루틴이 나와요.</li></ol>';
  const title = !linked ? '공부와 루틴을<br>휴대폰에서' : noBook ? 'PC에서 켜 주세요' : trouble ? '받지 못했어요' : '불러오는 중이에요';
  const sub = !linked ? 'PC의 스텔라 모아와 이어져요' : keep.get('mail') ? esc(keep.get('mail')) : '';
  return `<div class="hello"><header>${STAR}<h1>${title}</h1><p>${sub}</p></header><section>`
    + (!linked ? `<button class="btn" data-a="sign">Google 계정으로 연결</button><p class="hint" style="padding:0">PC에서 쓰는 Google 계정과 같은 계정을 골라 주세요. Google 드라이브의 스텔라 모아 전용 폴더만 읽고 써요. 다른 파일은 볼 수 없어요.</p><h2 style="font-size:17px;margin-top:10px">PC에서 먼저 켜 주세요</h2>${steps}<p class="hint" style="padding:0"><a href="https://rendodas1.github.io/stellamoa-releases/privacy.html" style="color:var(--blue)">개인정보처리방침</a></p>`
      : noBook ? `${steps}<button class="btn" data-a="now">다시 확인</button><button class="btn q" data-a="other">다른 Google 계정으로 연결</button>`
      : trouble ? '<p>인터넷 연결을 확인하고 다시 눌러 주세요.</p><button class="btn" data-a="now">다시 받기</button>' : '') + '</section></div>';
}

/** The line at the top: whether the PC has what was done here. */
function mark() {
  const s = $('sync');
  if (!s) return;
  const n = left().length, sent = keep.get('sent') === changes().at(-1)?.n;
  const [state, text] = trouble === 'sign' ? ['bad', '다시 연결해 주세요']
    : trouble === 'account' ? ['bad', '다른 계정이에요']
    : noBook && checked ? ['bad', n ? '아직 보내지 못했어요' : 'PC 내용이 없어요']
    : busy && n && !sent ? ['wait', '보내는 중']
    : trouble === 'net' || !navigator.onLine ? ['bad', n && !sent ? '인터넷이 되면 보낼게요' : '인터넷에 연결되지 않았어요']
    : n ? ['wait', sent ? 'PC가 켜져 있으면 곧 반영돼요' : '보내는 중']
    : ['', checked ? 'PC와 같아요' : '확인하는 중'];
  s.className = 'sync ' + state;
  s.querySelector('span').textContent = text;
}

let shown; // what goes by the clock, as last drawn
const clocked = () => [lesson(), eventsOn(now).filter(o => isOver(o, now, clock())).length].join();
function draw(top) {
  const v = view(), m = $('main'), y = m.scrollTop, had = document.activeElement?.dataset, focus = had?.k, went = m.contains(document.activeElement) && had?.go, typing = document.activeElement?.closest?.('main form');
  if (typing?.querySelector('input').value && !top) { mark(); return; } // not while a number is being written
  b = book && laidOver(book, left());
  $('nav').hidden = !b;
  m.innerHTML = !b ? hello() : v === 'plans' ? plans() : v === 'routine' ? routine() : v === 'today' ? today() : v === 'timetable' ? timetable() : v === 'dday' ? ddays() : plan(+v.slice(5) - 1);
  m.scrollTop = top ? 0 : y;
  shown = b && clocked();
  if (went) m.querySelector(`[data-go="${CSS.escape(went)}"]`)?.focus({ preventScroll: true });
  if (focus) m.querySelector(`[data-k="${CSS.escape(focus)}"]`)?.focus({ preventScroll: true });
  $('nav').innerHTML = TABS.map(t => `<a href="#${t[0]}" ${v.startsWith(t[0].slice(0, 4)) || (t[0] === 'today' && (v === 'timetable' || v === 'dday')) ? 'aria-current="page"' : ''}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${t[2]}"/></svg>${t[1]}</a>`).join('');
  mark();
}

// ---------------------------------------------------------------- what a tap does

let timer;
function toast(text, undo, star) {
  const o = $('toast');
  o.innerHTML = (star ? STAR.replace(' class="star"', '') : '') + `<span>${esc(text)}</span>` + (undo ? '<button>되돌리기</button>' : '');
  o.hidden = false;
  if (undo) o.querySelector('button').onclick = () => { o.hidden = true; undo(); };
  clearTimeout(timer);
  timer = setTimeout(() => { o.hidden = true; }, undo ? 6000 : 3000);
}

function move(list, to) {
  const from = list.map(d => [d.id, d.day]);
  change(...list.map(d => ({ kind: 'move', id: d.id, value: to, was: d.day })));
  toast(`${md(to)}로 옮겼어요`, () => change(...from.map(([id, day]) => ({ kind: 'move', id, value: day, was: to }))));
}

let opener;
function sheet(html, act, no = '닫기') {
  const s = $('sheet');
  opener = document.activeElement;
  s.innerHTML = `<div>${html}<button class="btn${no === '취소' ? ' q' : ''}" data-t="close">${no}</button></div>`;
  s.hidden = false;
  s.querySelector(s.querySelector('.bad') ? '[data-t=close]' : 'button').focus(); // never on what removes something
  s.onclick = e => {
    const t = e.target.closest('[data-t]')?.dataset.t;
    if (!t && e.target !== s) return;
    shut();
    if (t && t !== 'close') act(t);
  };
  s.onchange = e => { if (e.target.value) { shut(); act(e.target.value); } };
}
function shut() { if ($('sheet').hidden) return; $('sheet').hidden = true; opener?.focus?.({ preventScroll: true }); }

function moveSheet(d) {
  const sat = add(now, (6 - weekday(now) + 7) % 7), to = [[now, '오늘로'], [add(now, 1), '내일로'], [sat, '토요일로']].filter((e, i, a) => e[0] !== d.day && a.findIndex(x => x[0] === e[0]) === i);
  sheet(`<h3>${esc(d.title)}</h3><p>${[planOf(d).name, d.where, md(d.day)].filter(Boolean).map(esc).join(' · ')}</p>${to.map(e => `<button class="btn q" data-t="${e[0]}">${e[1]} 옮기기</button>`).join('')}<label for="day" style="font-size:14px;color:var(--sub)">다른 날로 옮기기</label><input type="date" id="day" min="2020-01-01" max="2099-12-31">`,
    day => { if (/^\d{4}-\d\d-\d\d$/.test(day) && day !== d.day) move([d], day); });
}

// ---- an event or a to-do: looking at it, and adding one
const found = key => { const day = key.split('@')[1]; return occurrences(b, day, day).find(o => keyOf(o) === key); };
/** How a change names it. */
const named = o => ({ id: o.item.id, day: o.item.was ?? o.day, ...(o.item.was ? { scope: 'one' } : {}) });

function itemSheet(o) {
  const i = o.item, line = (name, text) => text ? `<div><b>${name}</b><span>${esc(text)}</span></div>` : '';
  const when = `${md(o.day)} ${W[weekday(o.day)]}요일`, until = o.last > o.day ? `${md(o.last)} ${W[weekday(o.last)]}요일` : '';
  const time = !i.start ? when + (until ? ` ~ ${until}` : i.kind === 'event' ? ' 종일' : '') : `${when} ${i.start}${i.kind === 'todo' ? '까지' : i.end ? `~${until && until + ' '}${i.end}` : ''}`;
  const why = i.kind === 'day' ? '기념일은 PC에서 고쳐요.' : i.readOnly ? '받아 보기만 하는 캘린더의 일정이라 고칠 수 없어요.' : '';
  const more = b.edits && !why ? '<div class="two"><button class="btn q" data-t="edit">수정</button><button class="btn q bad" data-t="drop">삭제</button></div>' : i.waiting ? '<button class="btn q" data-t="drop">추가 취소</button>' : '';
  sheet(`<h3>${title(o)}</h3><div class="info">${line(i.kind === 'event' ? '시간' : '날짜', time)}${line('장소', i.place)}${line('메모', i.note)}</div>${i.waiting ? '<p>PC가 아직 받지 않았어요. PC에서 스텔라 모아가 켜지면 받아 가요.</p>' : b.edits && why ? `<p>${why}</p>` : ''}${more}`,
    a => { if (a === 'edit') editSheet(o); else if (a === 'drop' && !b.edits) drop(i.id); else if (a === 'drop') dropSheet(o); });
}
function drop(id) { change({ kind: 'drop', id }); toast('추가를 취소했어요'); }

function dropSheet(o) {
  const rep = o.item.repeat, gone = scope => { change({ kind: 'drop', ...named(o), ...(scope ? { scope } : {}) }); toast('삭제했어요'); };
  sheet(`<h3>${rep ? '반복하는 ' : ''}${o.item.kind === 'todo' ? '할 일' : '일정'}을 삭제할까요?</h3><p>${title(o)} · ${md(o.day)}<br>${o.item.waiting ? 'PC에도 들어가지 않아요.' : 'PC에서도 삭제돼요.' + (rep ? '' : ' PC의 휴지통에 30일 동안 남아 있어요.')}</p>`
    + (rep ? '<button class="btn q bad" data-t="one">이 날만 삭제</button><button class="btn q bad" data-t="following">이 날부터 모두 삭제</button><button class="btn q bad" data-t="all">지난 것까지 모두 삭제</button>' : '<button class="btn bad" data-t="gone">삭제</button>'),
    a => gone(a === 'gone' ? null : a), '취소');
}

function editSheet(o) {
  if (!o.item.repeat) { fillSheet(o.item.kind, o); return; }
  sheet(`<h3>어디까지 고칠까요?</h3><p>${title(o)} · 반복하는 ${o.item.kind === 'todo' ? '할 일' : '일정'}이에요.</p><button class="btn q" data-t="one">이 날만 수정</button><button class="btn q" data-t="all">지난 것까지 모두 수정</button>`,
    scope => fillSheet(o.item.kind, o, scope), '취소');
}

/** Adds an event or a to-do; with o it changes that one. scope: which days of a repeating one, "one" or "all". */
function fillSheet(kind, o, scope) {
  const isEvent = kind === 'event', later = (t, n) => { const m = (minutes(t) + n) % 1440; return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; };
  const old = o ? filled(o) : { title: '', place: '', note: '', day: sel, last: sel }, ends = isEvent || !!old.end, long = !!o && o.last > o.day, whole = scope === 'all';
  const field = (id, name, attr, value = '') => `<label>${name}<input id="${id}" name="${id}" ${attr} value="${esc(value)}"></label>`, text = 'maxlength="500" autocomplete="off"';
  const min = old.day < b.from ? old.day : b.from, max = old.last > b.until ? old.last : b.until, dates = `type="date" min="${min}" max="${max}"`;
  form(`<h3>${isEvent ? '일정' : '할 일'} ${o ? '수정' : '추가'}</h3>${field('what', isEvent ? '무슨 일정인가요?' : '무엇을 할까요?', text + ' enterkeyhint="done"', old.title)}`
    + (whole ? '' : long ? `<div class="two">${field('day', '시작하는 날', dates, old.day)}${field('last', '끝나는 날', dates, old.last)}</div>` : field('day', '날짜', dates, old.day))
    + (ends ? `<div class="two">${field('start', '시작', 'type="time"', old.start)}${field('end', '끝', 'type="time"', old.end)}</div>` : field('start', '몇 시까지', 'type="time"', old.start))
    + (isEvent || old.place ? field('place', '장소', text, old.place) : '')
    + (o && !o.item.cut ? `<label>메모<textarea name="note" rows="2" maxlength="5000">${esc(old.note)}</textarea></label>` : '')
    + `<p class="hint">${isEvent ? '시간을 비우면 종일 일정이 돼요.' : '시간은 비워도 돼요.'}${o?.item.cut ? ' 메모는 길어서 PC에서 고쳐요.' : ''}</p>`, o ? '저장' : '추가',
  f => {
    const v = name => f.elements[name]?.value.trim() || undefined, what = v('what'), start = v('start');
    const day = whole ? old.day : v('day');
    if (!what) return ['what', '제목을 적어 주세요.'];
    if (!day || day < min || day > max) return ['day', `${md(min)}부터 ${+max.slice(0, 4)}년 ${md(max)} 사이의 날짜로 골라 주세요.`];
    if (v('end') && !start) return ['start', '시작 시간도 골라 주세요.'];
    // An end left empty: an hour, unless it had none before either
    const end = !start ? undefined : v('end') ?? (isEvent && !(old.start && !old.end) ? later(start, 60) : undefined);
    let last = long && !whole ? v('last') : whole && long ? old.last : day;
    if (!last) return ['last', '끝나는 날을 골라 주세요.'];
    if (!long && end && minutes(end) <= minutes(start)) { if (end === start) return ['end', '끝나는 시간을 시작과 다르게 골라 주세요.']; last = add(day, 1); } // past midnight
    if (last < day) return ['last', '끝나는 날이 시작하는 날보다 빨라요.'];
    if (last === day && end && minutes(end) <= minutes(start)) return ['end', '끝나는 시간이 시작보다 빨라요.'];
    if (!start && old.end === '00:00' && last === old.last && last > day) last = add(last, -1); // it ended at the midnight before that day

    if (!whole) { sel = day; if (month) month = inRange(day) ? day.slice(0, 7) : month; }
    if (!o) {
      const id = crypto.randomUUID().replaceAll('-', '');
      change({ kind: 'add', id, value: what, type: kind, day, start, end, place: v('place') });
      toast(`${day === now ? '오늘' : md(day)} ${isEvent ? '일정' : '할 일'}에 추가했어요`, () => drop(id));
      return;
    }
    const to = {}, was = {}, differs = (name, value) => { if (value !== old[name]) { to[name] = value; was[name] = old[name]; } };
    differs('title', what);
    if (f.elements.place) differs('place', v('place') ?? '');
    if (f.elements.note) differs('note', v('note') ?? '');
    const when = { day, last, start, end };
    if (['day', 'last', 'start', 'end'].some(k => when[k] !== old[k])) { Object.assign(to, when); for (const k in when) was[k] = old[k]; }
    if (!Object.keys(to).length) return;
    const name = { ...named(o), ...(scope ? { scope } : {}) };
    change({ kind: 'edit', ...name, to, old: was });
    toast('고쳤어요', () => { if (!whole && to.day) sel = old.day; change({ kind: 'edit', ...name, to: was, old: to }); });
  });
  const f = $('sheet').querySelector('form').elements;
  if (f.day && f.last) { let from = old.day; f.day.addEventListener('change', () => { if (f.day.value && f.last.value) { f.last.value = add(f.last.value, daysTo(f.day.value, from)); from = f.day.value; } }); }
  if (isEvent && !long) {
    let own = false, length = old.end ? (minutes(old.end) - minutes(old.start) + 1440) % 1440 || 60 : 60; // until the end is chosen by hand it moves along
    f.end.addEventListener('input', () => { own = !!f.end.value; });
    f.start.addEventListener('input', () => { if (!own && !(old.start && !old.end)) f.end.value = f.start.value ? later(f.start.value, length) : ''; });
  }
}

/** A sheet that is filled in. done gives back [field, what is wrong], or nothing when it is fine. */
function form(html, yes, done) {
  const s = $('sheet'), written = () => [...s.querySelectorAll('input,textarea')].map(x => x.value).join('\n');
  opener = document.activeElement;
  s.innerHTML = `<div><form novalidate>${html}<p class="wrong" role="alert"></p><div class="two"><button type="button" class="btn q" data-t="close">취소</button><button class="btn">${yes}</button></div></form></div>`;
  s.hidden = false;
  s.onchange = null;
  s.onclick = e => { if (e.target.closest('[data-t]') || (e.target === s && written() === blank)) shut(); }; // a tap beside it does not throw away what was written
  const blank = written();
  s.querySelector('form').onsubmit = e => {
    e.preventDefault();
    const bad = done(e.target);
    if (!bad) { shut(); return; }
    s.querySelector('.wrong').textContent = bad[1];
    e.target.elements[bad[0]].focus();
  };
  s.querySelector('input').focus();
}

let install; // Chrome's offer to put the page on the home screen
addEventListener('beforeinstallprompt', e => { e.preventDefault(); install = e; });

function accountSheet() {
  const n = left().length;
  sheet(`<h3>PC와 맞추기</h3><p>${esc(stranger ?? keep.get('mail') ?? '')}${n ? `<br>PC가 아직 받지 않은 것 ${n}개. PC에서 스텔라 모아가 켜지면 받아 가요.` : ''}</p><button class="btn q" data-t="now">지금 맞추기</button>${install ? '<button class="btn q" data-t="install">홈 화면에 추가</button>' : ''}<button class="btn q" data-t="leave">이 휴대폰에서 연결 끊기</button>`, act);
}

function act(a) {
  if (a === 'sign') { keep.set('ask', null); signIn(keep.get('linked') ? '' : 'select_account'); }
  else if (a === 'other') signIn('select_account');
  else if (a === 'reload') location.reload();
  else if (a === 'now') { if (!pass()) act('sign'); else sync(); }
  else if (a === 'install') { install?.prompt(); install = null; }
  else if (a === 'account') accountSheet();
  else if (a === 'known') { keep.set('guide', true); draw(); }
  else if (a === 'guide') sheet(`<h3>쓰는 법</h3><div class="guide">${HOWTO}</div>`, act);
  else if (a === 'late') { late = !late; draw(); }
  else if (a === 'lateTodo') { lateTodo = !lateTodo; draw(); }
  else if (a === 'month') { month = month ? null : inRange(sel) ? sel.slice(0, 7) : now.slice(0, 7); draw(); $('main').querySelector('[data-a=month]')?.focus({ preventScroll: true }); }
  else if (a === 'pull') move(behind(), now);
  else if (a === 'leave') {
    const n = left().length;
    sheet(`<h3>연결을 끊을까요?</h3><p>${n ? `PC가 아직 받지 않은 ${n}개는 반영되지 않을 수 있어요. ` : ''}이 휴대폰에 받아 둔 내용만 지워요. PC의 계획과 기록은 그대로 있어요.</p><button class="btn q" data-t="gone">연결 끊기</button>`, () => {
      // Not taken back at Google: that would sign the PC out as well.
      for (const k of ['pass', 'linked', 'ask', 'mail', 'book', 'tag', 'nobook', 'changes', 'sent', 'tried', 'cheered', 'guide']) keep.set(k, null);
      book = tag = trouble = stranger = null; noBook = false; location.hash = 'today'; draw(true);
    });
  }
}

$('main').addEventListener('click', e => {
  const t = e.target.closest('button');
  if (!t) return;
  const d = t.dataset;
  if (d.k) {
    if (d.k.includes('@')) {
      const o = found(d.k), on = t.getAttribute('aria-checked') === 'true';
      if (!o || d.busy) return;
      d.busy = 1;
      t.setAttribute('aria-checked', !on);
      setTimeout(() => change({ kind: 'done', ...named(o), value: on ? '0' : '1', was: on ? '1' : '0' }), 240);
      return;
    }
    const [id, step] = d.k.split('/'), item = b.days.find(x => x.id === id), on = t.getAttribute('aria-checked') === 'true';
    if (!item || t.dataset.busy) return;
    t.dataset.busy = 1;
    t.setAttribute('aria-checked', !on);
    const c = { kind: 'done', id, value: on ? '0' : '1', was: on ? '1' : '0' };
    if (step != null) Object.assign(c, { kind: 'step', step: +step, name: b.routines.find(r => r.id === item.plan)?.sets[item.set]?.exercises[step]?.name });
    setTimeout(() => {
      change(c);
      const a = studyOn(now);
      if (!on && step == null && item.day === now && cheered !== now && a.length && a.every(x => x.done)) { cheered = now; keep.set('cheered', now); toast('오늘 공부를 다 했어요!', null, true); }
    }, 240); // the tick is drawn first
  }
  else if (d.d) { sel = d.d; if (month && inRange(sel)) month = sel.slice(0, 7); draw(); $('main').querySelector(`[data-d="${sel}"]`)?.focus({ preventScroll: true }); }
  else if (d.j) { month = d.j; draw(); $('main').querySelector(`.month .${t.classList.contains('prev') ? 'prev' : 'next'}`)?.focus({ preventScroll: true }); }
  else if (d.n) fillSheet(d.n);
  else if (d.e) { const o = found(d.e); if (o) itemSheet(o); }
  else if (d.m) moveSheet(b.days.find(x => x.id === d.m));
  else if (d.go) { openWeek = null; location.hash = d.go; }
  else if (d.w) { openWeek = openWeek === d.w ? '' : d.w; draw(); }
  else if (d.s) { openSet = t.getAttribute('aria-expanded') === 'true' ? '' : d.s; draw(); }
  else if (d.a) act(d.a);
});
$('main').addEventListener('submit', e => {
  e.preventDefault();
  const id = e.target.dataset.log, input = e.target.querySelector('input'), p = b.plans.find(p => p.id === id), page = +input.value.trim();
  if (!Number.isInteger(page) || page < 1 || page > 99999 || (p.log.last && page > p.log.last)) { toast(p.log.last ? `1부터 ${p.log.last} 사이의 숫자로 적어 주세요.` : '숫자로 적어 주세요.'); return; }
  input.value = '';
  input.blur();
  change({ kind: 'page', id, value: String(page) });
  toast(`${page}${p.unit}까지 적었어요`);
});
addEventListener('keydown', e => { if (e.key === 'Escape') shut(); });
addEventListener('hashchange', () => { shut(); draw(true); });

function look() {
  if (document.hidden) return;
  const day = iso(new Date());
  if (day !== now) { if (sel === now) sel = day; now = day; draw(); }
  else if (b && ['today', 'timetable'].includes(view()) && shown !== clocked()) draw(); // the minutes left go down
  if (!renew()) sync();
}
document.addEventListener('visibilitychange', look);
addEventListener('online', look);
addEventListener('offline', mark);
setInterval(look, 60000);

comeBack();
fitWidth();
draw(true);
if (said) toast(said);
if (!(keep.get('linked') && renew())) sync();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
