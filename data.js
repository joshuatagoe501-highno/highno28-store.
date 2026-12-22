// Highno28 website data layer.
// Connects the store and admin pages to the Highno28 Supabase database.
// Customers: orders are placed through checked server functions (prices and totals are verified on the server).
// Admin: signs in with email and password; only accounts on the admins list can manage the store.
(() => {
  const SB_URL = 'https://mqsrmfosyldslumlmwey.supabase.co';
  const SB_KEY = 'sb_publishable_DsRlPcve42A3glrlEGbbHg_CLYBcFUI';
  const isAdminPage = /admin/.test(location.pathname);
  const sb = window.supabase.createClient(SB_URL, SB_KEY, { auth: { persistSession: true, autoRefreshToken: true, storageKey: 'h28-auth' } });

  // ---- customer identity: a private id + key kept in this browser ----
  const UID_RE = /^web-[0-9a-f-]{36}$/;
  let uid = null, tok = null;
  try { uid = localStorage.getItem('h28-uid'); tok = localStorage.getItem('h28-tok'); localStorage.removeItem('h28-local-db'); } catch (e) {}
  if (!uid || !UID_RE.test(uid) || !tok) {
    uid = 'web-' + crypto.randomUUID(); tok = crypto.randomUUID() + crypto.randomUUID();
    try { localStorage.setItem('h28-uid', uid); localStorage.setItem('h28-tok', tok); } catch (e) {}
  }
  const webUid = uid, webTok = tok; // this browser's guest order book
  let customer = null;              // signed-in customer (store pages)

  const clone = x => (x == null ? x : JSON.parse(JSON.stringify(x)));
  // last products and settings this browser loaded, shown at once while fresh data arrives
  try {
    const pc = JSON.parse(localStorage.getItem('h28-pc') || 'null');
    window.__H28_P0 = Array.isArray(pc) ? pc : [];
    const sc = JSON.parse(localStorage.getItem('h28-sc') || 'null');
    if (sc && typeof sc === 'object') window.__H28_S0 = sc;
  } catch (e) { window.__H28_P0 = []; }
  const saveCache = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} };
  const fail = e => { const m = (e && (e.message || e.error_description)) || 'Something went wrong'; const err = new Error(m); err.code = e && e.code; return err; };
  const docSnap = (id, data) => ({ exists: data != null, id, data: () => clone(data), metadata: { fromCache: false } });
  const colSnap = rows => ({ empty: !rows.length, docs: rows.map(r => ({ id: r.id, exists: true, data: () => clone(r.data) })), metadata: { fromCache: false } });

  let myCache = null;
  async function getMy(force) {
    if (myCache && !force) return myCache;
    const { data, error } = await sb.rpc('get_my', { p_uid: uid, p_token: tok });
    if (error) throw fail(error);
    myCache = data || { list: [] };
    return myCache;
  }

  // ---- reads ----
  async function readDoc(path) {
    const [col, id, ...rest] = path.split('/');
    if (col === 'settings') {
      const { data, error } = await sb.from('settings').select('data').eq('id', id).maybeSingle();
      if (error) throw fail(error); if (data && id === 'store' && !isAdminPage) saveCache('h28-sc', data.data); return data ? data.data : null;
    }
    if (col === 'products') {
      const { data, error } = await sb.from('products').select('data').eq('id', id).maybeSingle();
      if (error) throw fail(error); return data ? data.data : null;
    }
    if (col === 'track') {
      const { data, error } = await sb.rpc('get_track', { p_ref: id });
      if (error) throw fail(error); return data || null;
    }
    if (col === 'orders') {
      if (id === uid) { const m = await getMy(true); return { list: m.list || [] }; }
      const { data, error } = await sb.from('order_docs').select('data').eq('uid', id).maybeSingle();
      if (error) throw fail(error); return data ? { list: data.data.list || [] } : null;
    }
    if (col === 'data' && id === 'users' && rest[0] === uid && rest[1] === 'profile') {
      const m = await getMy(false); return m.profile || null;
    }
    return null;
  }
  async function readCol(col) {
    if (col === 'products') {
      const { data, error } = await sb.from('products').select('id,data');
      if (error) throw fail(error);
      if (!isAdminPage) saveCache('h28-pc', data.map(r => ({ id: r.id, ...r.data })).filter(p => p.active !== false && p.n).sort((a, b) => (a.order ?? 0) - (b.order ?? 0)));
      return data.map(r => ({ id: r.id, data: r.data }));
    }
    if (col === 'orders') {
      const { data, error } = await sb.from('order_docs').select('uid,data');
      if (error) throw fail(error); return data.map(r => ({ id: r.uid, data: { list: r.data.list || [] } }));
    }
    if (col === 'subs') {
      const { data, error } = await sb.from('subs').select('id,email,created_at');
      if (error) throw fail(error); return data.map(r => ({ id: String(r.id), data: { email: r.email, at: Date.parse(r.created_at) } }));
    }
    return [];
  }

  // ---- writes ----
  async function writeDoc(path, value, mode) {
    const [col, id, ...rest] = path.split('/');
    if (col === 'products') {
      if (mode === 'delete') { const { error } = await sb.from('products').delete().eq('id', id); if (error) throw fail(error); return; }
      let data = value;
      if (mode === 'update') { const cur = await readDoc(path); if (!cur) throw new Error('missing'); data = { ...cur, ...value }; }
      const { error } = await sb.from('products').upsert({ id, data, updated_at: new Date().toISOString() });
      if (error) throw fail(error); return;
    }
    if (col === 'settings') {
      let data = value;
      if (mode === 'update') { const cur = await readDoc(path); data = { ...(cur || {}), ...value }; }
      const { error } = await sb.from('settings').upsert({ id, data, updated_at: new Date().toISOString() });
      if (error) throw fail(error); return;
    }
    if (col === 'orders' && id === uid && !isAdminPage) {
      // customer placing an order: send only orders the server has not seen yet
      const known = new Set(((await getMy(true)).list || []).map(o => o.ref));
      for (const o of (value.list || [])) {
        if (known.has(o.ref)) continue;
        const { error } = await sb.rpc('place_order', { p_uid: uid, p_token: tok, p_order: o });
        if (error) throw fail(error);
      }
      myCache = null; return;
    }
    if (col === 'orders') {
      const { data: cur, error: e1 } = await sb.from('order_docs').select('data').eq('uid', id).maybeSingle();
      if (e1) throw fail(e1); if (!cur) throw new Error('order not found');
      const { error } = await sb.from('order_docs').update({ data: { ...cur.data, list: value.list || [] }, updated_at: new Date().toISOString() }).eq('uid', id);
      if (error) throw fail(error); return;
    }
    if (col === 'track') {
      if (!isAdminPage) return; // the server writes tracking when an order is placed
      const { data: curT } = await sb.from('track').select('data').eq('ref', id).maybeSingle();
      const merged = { ...value };
      if (curT && curT.data && curT.data.live && !('live' in value)) merged.live = curT.data.live;
      const { error } = await sb.from('track').upsert({ ref: id, data: merged, updated_at: new Date().toISOString() });
      if (error) throw fail(error); return;
    }
    if (col === 'subs') {
      const { error } = await sb.rpc('add_sub', { p_email: (value && value.email) || '' });
      if (error) throw fail(error); return;
    }
    if (col === 'data' && id === 'users' && rest[0] === uid && rest[1] === 'profile') {
      const { error } = await sb.rpc('save_my_profile', { p_uid: uid, p_token: tok, p_profile: value || {} });
      if (error) throw fail(error); if (myCache) myCache.profile = value; return;
    }
    throw new Error('Not allowed');
  }

  // ---- live updates: refresh after every write and every 20 seconds ----
  const listeners = [];
  async function run(l) {
    try { l.cb(l.col ? colSnap(await readCol(l.col)) : docSnap(l.doc.split('/').pop(), await readDoc(l.doc))); }
    catch (e) { if (l.err) l.err(e); }
  }
  const refreshAll = () => listeners.forEach(run);
  setInterval(() => { if (!document.hidden) refreshAll(); }, 20000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshAll(); });
  const listen = l => { listeners.push(l); run(l); return () => { const i = listeners.indexOf(l); if (i >= 0) listeners.splice(i, 1); }; };
  const after = p => p.then(r => { setTimeout(refreshAll, 50); return r; });

  const doc = path => ({
    id: path.split('/').pop(),
    get: async () => docSnap(path.split('/').pop(), await readDoc(path)),
    set: v => after(writeDoc(path, v, 'set')),
    update: v => after(writeDoc(path, v, 'update')),
    delete: () => after(writeDoc(path, null, 'delete')),
    onSnapshot: (cb, err) => listen({ doc: path, cb, err })
  });
  const db = {
    doc,
    collection: col => ({
      doc: id => doc(col + '/' + (id || ('p-' + crypto.randomUUID().slice(0, 8)))),
      onSnapshot: (cb, err) => listen({ col, cb, err })
    })
  };

  // ---- admin sign-in ----
  let adminState = null; // {user, isAdmin}
  async function checkAdmin() {
    const { data: { session } } = await sb.auth.getSession();
    if (!session) return { user: null, isAdmin: false };
    const { data } = await sb.rpc('is_admin');
    return { user: session.user, isAdmin: !!data };
  }
  function gateForm(msg) {
    const g = document.getElementById('gate'); if (!g) return;
    g.innerHTML = `<span id="gateT" hidden></span><span id="gateP" hidden></span><img src="/logo.png" alt="Highno28" style="height:64px">
      <h2 style="margin:6px 0 0">Store admin</h2>
      <p id="gMsg" style="margin:0;max-width:340px">${msg || 'Sign in with your admin email and password.'}</p>
      <form id="gForm" style="display:grid;gap:10px;width:min(340px,90vw);text-align:left">
        <label style="display:grid;gap:4px;font-weight:600">Email<input id="gEmail" type="email" required autocomplete="username" style="font:16px inherit;padding:12px;border:1px solid #d5dbe6;border-radius:12px"></label>
        <label style="display:grid;gap:4px;font-weight:600">Password<input id="gPass" type="password" required minlength="8" autocomplete="current-password" style="font:16px inherit;padding:12px;border:1px solid #d5dbe6;border-radius:12px"></label>
        <button class="btn" type="submit" id="gGo" style="justify-content:center;background:linear-gradient(90deg,#3b5bdb,#7b5cff);color:#fff;border:0;min-height:46px">Sign in</button>
        <button type="button" id="gMode" style="background:none;border:0;color:#5b4bd6;font-weight:700;cursor:pointer">First time? Create your admin account</button>
      </form>
      <a href="/" style="color:#5b6b85">Back to the store</a>`;
    let signup = false;
    const msgEl = document.getElementById('gMsg');
    document.getElementById('gMode').onclick = () => {
      signup = !signup;
      document.getElementById('gGo').textContent = signup ? 'Create account' : 'Sign in';
      document.getElementById('gMode').textContent = signup ? 'Already have an account? Sign in' : 'First time? Create your admin account';
      document.getElementById('gPass').autocomplete = signup ? 'new-password' : 'current-password';
      msgEl.textContent = signup ? 'Choose a password of at least 8 characters. After you create it, the store owner turns on admin access for this account.' : 'Sign in with your admin email and password.';
    };
    document.getElementById('gForm').onsubmit = async e => {
      e.preventDefault();
      const email = document.getElementById('gEmail').value.trim(), password = document.getElementById('gPass').value;
      const btn = document.getElementById('gGo'); btn.disabled = true; msgEl.textContent = signup ? 'Creating your account…' : 'Signing in…';
      try {
        if (signup) {
          const { data, error } = await sb.auth.signUp({ email, password, options: { emailRedirectTo: location.origin + '/admin.html' } });
          if (error) throw error;
          if (!data.session) {
            const r = await sb.auth.signInWithPassword({ email, password });
            if (r.error) { msgEl.innerHTML = 'Account created for <b>' + email.replace(/</g, '&lt;') + '</b>. Admin access still has to be turned on for it, then you can sign in here.'; btn.disabled = false; return; }
          }
        } else {
          const { error } = await sb.auth.signInWithPassword({ email, password });
          if (error) throw error;
        }
        location.reload();
      } catch (err) {
        const m = err.message || 'Could not sign in';
        msgEl.textContent = /confirm/i.test(m) ? 'This account is waiting for admin access to be turned on.' : /invalid/i.test(m) ? 'That email and password don’t match.' : m;
        btn.disabled = false;
      }
    };
  }
  function signOutButton(email) {
    const b = document.createElement('button');
    b.textContent = 'Sign out' + (email ? ' (' + email + ')' : '');
    b.style.cssText = 'position:fixed;right:14px;bottom:14px;z-index:9999;padding:9px 14px;border-radius:999px;border:1px solid #d5dbe6;background:#fff;color:#0b1730;font:600 13px system-ui,sans-serif;box-shadow:0 6px 20px #0b173022;cursor:pointer';
    b.onclick = async () => { await sb.auth.signOut(); location.reload(); };
    document.body.appendChild(b);
  }

  const userApi = {
    id: async () => (isAdminPage ? ((adminState && adminState.user && adminState.user.id) || null) : uid),
    me: async () => {
      if (isAdminPage) return adminState && adminState.user ? { name: (adminState.user.email || '').split('@')[0] } : null;
      if (!customer) return null;
      const m = customer.user_metadata || {};
      return { name: m.name || customer.email || customer.phone || '' };
    },
    canEdit: async () => !!(adminState && adminState.isAdmin),
    isOwner: async () => !!(adminState && adminState.isAdmin)
  };
  const assets = {
    upload: async file => {
      const ext = ((file.name || '').split('.').pop() || 'bin').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 5) || 'bin';
      const id = 'sb-' + crypto.randomUUID() + '.' + ext;
      const { error } = await sb.storage.from('media').upload(id, file, { contentType: file.type || undefined, upsert: false });
      if (error) throw fail(error);
      return { id };
    }
  };

  // ---- real customer reviews (only verified buyers of delivered orders can write one) ----
  window.H28_reviews = {
    async all() { const { data, error } = await sb.from('reviews').select('id,product_id,name,rating,body,created_at').order('created_at', { ascending: false }).limit(2000); if (error) throw fail(error); return data || []; },
    async add(ref, pid, rating, body) { await ready; const { error } = await sb.rpc('add_review', { p_uid: uid, p_token: tok, p_ref: ref, p_product: pid, p_rating: rating, p_body: body || '' }); if (error) throw fail(error); },
    async remove(id) { const { error } = await sb.from('reviews').delete().eq('id', id); if (error) throw fail(error); }
  };

  const ready = (async () => {
    if (!isAdminPage) {
      try {
        const { data: { session } } = await sb.auth.getSession();
        if (session && session.user) {
          customer = session.user;
          uid = 'u-' + session.user.id; tok = '';
          try { const { data: n } = await sb.rpc('claim_guest', { p_uid: webUid, p_token: webTok }); if (n) myCache = null; } catch (e) {}
          try {
            const m = session.user.user_metadata || {};
            const mine = await getMy(true);
            if (!mine.profile || (!mine.profile.phone && !mine.profile.email)) {
              const prof = { ...(mine.profile || {}), name: (mine.profile && mine.profile.name) || m.name || '', email: session.user.email || m.contact_email || '', phone: (session.user.phone ? '+' + String(session.user.phone).replace(/^\+/, '') : '') || m.contact_phone || '' };
              await sb.rpc('save_my_profile', { p_uid: uid, p_token: tok, p_profile: prof }); myCache = null;
            }
          } catch (e) {}
        }
      } catch (e) {}
      window.H28_signedIn = !!customer;
      try { const hi = () => { const el = document.getElementById('acctHi'); if (!el) return setTimeout(hi, 50); const m = (customer && customer.user_metadata) || {}; el.textContent = customer ? 'Hello, ' + (String(m.first_name || m.name || '').trim().split(' ')[0] || 'there') : 'Hello, sign in'; }; hi(); } catch (e) {}
      if (/[?&](welcome|reset)=1/.test(location.search) && location.hash !== '#account') {
        if (/[?&]welcome=1/.test(location.search)) history.replaceState(null, '', location.pathname + '#account'); else location.hash = '#account';
        window.dispatchEvent(new HashChangeEvent('hashchange'));
      }
      return;
    }
    adminState = await checkAdmin();
    if (!adminState.user) { const wait = () => (document.getElementById('gate') ? gateForm() : setTimeout(wait, 50)); wait(); return 'signin'; }
    const addBtn = () => (document.body ? signOutButton(adminState.user.email) : setTimeout(addBtn, 50)); addBtn();
    return adminState.isAdmin ? 'admin' : 'notadmin';
  })();

  // ================= customer accounts (store pages) =================
  const escH = t => String(t == null ? '' : t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const normPhone = v => {
    let d = String(v || '').replace(/[^\d+]/g, '');
    if (d.startsWith('00')) d = '+' + d.slice(2);
    if (/^0\d{9}$/.test(d)) d = '+233' + d.slice(1);   // Ghana local format, e.g. 024 123 4567
    if (/^233\d{9}$/.test(d)) d = '+' + d;
    return d;
  };
  const friendly = m => {
    m = m || '';
    if (/invalid login|invalid credentials/i.test(m)) return 'That email or phone and password don’t match.';
    if (/already registered|already exists/i.test(m)) return 'An account with this email or phone already exists. Sign in instead.';
    if (/token has expired|otp.*(expired|invalid)|invalid.*otp|token.*invalid/i.test(m)) return 'That code is wrong or has expired. Request a new one.';
    if (/phone.*(provider|unsupported|disabled)|sms.*(provider|disabled)|unsupported phone/i.test(m)) return 'Sign-up by phone isn’t switched on yet. Please use your email for now.';
    if (/rate limit|too many|security purposes/i.test(m)) return 'Too many attempts. Please wait a minute and try again.';
    if (/password.*(6|8|short|weak)/i.test(m)) return 'Choose a stronger password: at least 8 characters.';
    if (/email not confirmed|phone not confirmed/i.test(m)) return 'Please confirm your account with the code we sent you.';
    return m;
  };
  const AUTH_CSS = `#authBox{margin:0 0 22px}
  .ab{background:var(--card,#fff);border:1px solid var(--line,#e3e8f0);border-radius:22px;padding:24px;max-width:520px;margin:0 auto;box-shadow:0 18px 40px #0b173012}
  .ab h3{font-size:24px;margin:0 0 4px}.ab p{margin:0;color:var(--soft,#5b6b85)}
  .ab .seg{display:flex;gap:6px;background:#eef1f6;border-radius:999px;padding:4px;margin:16px 0 4px}
  .ab .seg button{flex:1;border:0;background:none;border-radius:999px;min-height:40px;font-weight:700;color:#3c4a63;cursor:pointer}
  .ab .seg button.on{background:#fff;color:#0b1730;box-shadow:0 2px 8px #0b17301a}
  .ab form{display:grid;gap:12px;margin-top:14px}.ab label{display:grid;gap:5px;font-weight:600;font-size:14px}
  .ab input{font:16px inherit;padding:12px 14px;border:1px solid var(--line,#d5dbe6);border-radius:12px;background:#fff;color:#0b1730}
  .ab .go{min-height:48px;border:0;border-radius:999px;color:#fff;font-weight:800;font-size:15px;cursor:pointer;background:linear-gradient(100deg,#3b5bdb,#7b5cff,#e0479e)}
  .ab .go:disabled{opacity:.6}.ab .lnk{background:none;border:0;color:#5b4bd6;font-weight:700;cursor:pointer;padding:4px 0;justify-self:start}
  .ab .msg{min-height:20px;font-size:14px;color:#5b6b85}.ab .msg.err{color:#c2304f}
  .ab .code{letter-spacing:.5em;text-align:center;font-size:22px;font-weight:800}
  .ab .nm2{display:grid;grid-template-columns:1fr 1fr;gap:10px}.ab .nm2 input{min-width:0;width:100%}
  .ab .pw{position:relative;display:block}.ab .pw input{width:100%;padding-right:52px}
  .ab .eye{position:absolute;right:6px;top:50%;transform:translateY(-50%);width:40px;height:40px;border:0;background:none;border-radius:10px;display:grid;place-items:center;color:#5b6b85;cursor:pointer}
  .ab .eye:hover{background:#eef1f6;color:#0b1730}.ab .eye svg{width:22px;height:22px}
  .ab .pwhint{font-size:12.5px;font-weight:500;color:#5b6b85}.ab .pwhint.bad{color:#c2304f}.ab .pwhint.good{color:#139a8a}
  .abar{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;background:var(--card,#fff);border:1px solid var(--line,#e3e8f0);border-radius:16px;padding:12px 16px}
  .abar b{font-weight:800}.abar button{border:1px solid var(--line,#d5dbe6);background:none;border-radius:999px;padding:8px 14px;font-weight:700;cursor:pointer;color:inherit}`;
  const EYE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z"/><circle cx="12" cy="12" r="3"/></svg>';
  const EYE_OFF = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 19c-7 0-11-7-11-7a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 7 11 7a18.5 18.5 0 0 1-2.16 3.19M14.12 14.12a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>';
  const pwField = (id, label, ac) => `<label>${label}<span class="pw"><input id="${id}" type="password" minlength="8" autocomplete="${ac}" required><button type="button" class="eye" data-eye="${id}" aria-label="Show password" aria-pressed="false">${EYE}</button></span></label>`;
  function wirePw(root) {
    root.querySelectorAll('[data-eye]').forEach(b => b.onclick = () => {
      const inp = document.getElementById(b.dataset.eye), show = inp.type === 'password';
      inp.type = show ? 'text' : 'password'; b.innerHTML = show ? EYE_OFF : EYE;
      b.setAttribute('aria-label', show ? 'Hide password' : 'Show password'); b.setAttribute('aria-pressed', String(show));
      inp.focus({ preventScroll: true });
    });
    const a = root.querySelector('[data-pw1]'), c = root.querySelector('[data-pw2]'), h = root.querySelector('.pwhint[data-match]');
    if (a && c && h) {
      const upd = () => {
        if (!c.value) { h.textContent = 'At least 8 characters.'; h.className = 'pwhint'; c.setCustomValidity(''); return; }
        const ok = a.value === c.value;
        h.textContent = ok ? '✓ Passwords match' : 'Passwords don’t match yet'; h.className = 'pwhint ' + (ok ? 'good' : 'bad');
        c.setCustomValidity(ok ? '' : 'Passwords don’t match');
      };
      a.addEventListener('input', upd); c.addEventListener('input', upd); upd();
    }
  }
  const pwPair = (id1, id2, label1) => pwField(id1, label1, 'new-password').replace('<input ', '<input data-pw1 ') + pwField(id2, 'Confirm password', 'new-password').replace('<input ', '<input data-pw2 ') + '<span class="pwhint" data-match>At least 8 characters.</span>';
  let authMode = 'in', authBy = 'email', pending = null; // pending: {kind:'signup'|'login', email|phone}
  function renderAuth() {
    const box = document.getElementById('authBox'); if (!box) return;
    if (!document.getElementById('authCss')) { const st = document.createElement('style'); st.id = 'authCss'; st.textContent = AUTH_CSS; document.head.appendChild(st); }
    if (customer && /[?&]reset=1/.test(location.search)) {
      box.innerHTML = `<div class="ab"><h3>Choose a new password</h3><form id="abNew">${pwPair('abNP', 'abNP2', 'New password')}<button class="go" type="submit">Save new password</button><div class="msg" id="abMsg"></div></form></div>`;
      wirePw(box);
      document.getElementById('abNew').onsubmit = async e => {
        e.preventDefault(); const msg = document.getElementById('abMsg');
        const { error } = await sb.auth.updateUser({ password: document.getElementById('abNP').value });
        if (error) { msg.className = 'msg err'; msg.textContent = friendly(error.message); return; }
        location.replace(location.origin + '/#account');
      };
      return;
    }
    if (customer) {
      const m = customer.user_metadata || {};
      box.innerHTML = `<div class="abar"><span>Signed in as <b>${escH(m.name || customer.email || customer.phone)}</b>${m.name ? ` · <span style="color:var(--soft)">${escH(customer.email || customer.phone || '')}</span>` : ''}</span><button type="button" id="abOut">Sign out</button></div>`;
      document.getElementById('abOut').onclick = async () => { await sb.auth.signOut(); location.hash = '#account'; location.reload(); };
      return;
    }
    if (pending) {
      const who = pending.email || pending.phone;
      box.innerHTML = `<div class="ab"><h3>${pending.email ? 'Check your email' : 'Enter your code'}</h3><p>${pending.email ? `We sent an email to <b>${escH(who)}</b>. Tap the link in it, or enter the code from it below. Check your spam folder too.` : `We sent a 6-digit code to <b>${escH(who)}</b>. It can take a minute to arrive.`}</p>
        <form id="abCode"><label>Code<input id="abOtp" class="code" inputmode="numeric" autocomplete="one-time-code" maxlength="8" required></label>
        ${pending.kind === 'reset' ? pwPair('abNewPass', 'abNewPass2', 'New password') : ''}
        <button class="go" type="submit">${pending.kind === 'reset' ? 'Set new password' : 'Confirm'}</button>
        <div class="msg" id="abMsg" aria-live="polite"></div>
        <div style="display:flex;gap:16px;flex-wrap:wrap"><button type="button" class="lnk" id="abResend">Send a new code</button><button type="button" class="lnk" id="abBack">Use a different email or phone</button></div></form></div>`;
      const msg = document.getElementById('abMsg');
      wirePw(box);
      document.getElementById('abBack').onclick = () => { pending = null; renderAuth(); };
      document.getElementById('abResend').onclick = async () => {
        msg.className = 'msg'; msg.textContent = 'Sending…';
        let r;
        if (pending.kind === 'signup') r = await sb.auth.resend(pending.email ? { type: 'signup', email: pending.email } : { type: 'sms', phone: pending.phone });
        else r = await sb.auth.signInWithOtp(pending.email ? { email: pending.email, options: { shouldCreateUser: false } } : { phone: pending.phone, options: { shouldCreateUser: false } });
        if (r.error) { msg.className = 'msg err'; msg.textContent = friendly(r.error.message); } else msg.textContent = 'A new code is on its way.';
      };
      document.getElementById('abCode').onsubmit = async e => {
        e.preventDefault(); msg.className = 'msg'; msg.textContent = 'Checking…';
        const token = document.getElementById('abOtp').value.replace(/\s/g, '');
        const type = pending.email ? (pending.kind === 'signup' ? 'signup' : 'email') : 'sms';
        const { error } = await sb.auth.verifyOtp(pending.email ? { email: pending.email, token, type } : { phone: pending.phone, token, type });
        if (error) { msg.className = 'msg err'; msg.textContent = friendly(error.message); return; }
        if (pending.kind === 'reset') {
          const { error: e2 } = await sb.auth.updateUser({ password: document.getElementById('abNewPass').value });
          if (e2) { msg.className = 'msg err'; msg.textContent = friendly(e2.message); return; }
        }
        location.hash = '#account'; location.reload();
      };
      return;
    }
    const isUp = authMode === 'up', isReset = authMode === 'reset';
    box.innerHTML = `<div class="ab"><h3>${isReset ? 'Sign in with a code' : isUp ? 'Create your account' : 'Sign in to your account'}</h3>
      <p>${isReset ? 'We’ll send you a code to sign in, and you can choose a new password.' : 'See your orders and live tracking on any device.'}</p>
      ${isReset ? '' : `<div class="seg" role="tablist"><button type="button" data-m="in" class="${!isUp ? 'on' : ''}">Sign in</button><button type="button" data-m="up" class="${isUp ? 'on' : ''}">Create account</button></div>`}
      <div class="seg" style="margin-top:8px"><button type="button" data-by="email" class="${authBy === 'email' ? 'on' : ''}">Email</button><button type="button" data-by="phone" class="${authBy === 'phone' ? 'on' : ''}">Phone</button></div>
      <form id="abForm">
        ${isUp ? '<div class="nm2"><label>First name<input id="abFirst" autocomplete="given-name" required></label><label>Last name<input id="abLast" autocomplete="family-name" required></label></div>' : ''}
        ${authBy === 'email' ? '<label>Email<input id="abId" type="email" autocomplete="email" required></label>' : '<label>Phone number<input id="abId" type="tel" autocomplete="tel" placeholder="024 123 4567" required></label>'}
        ${isUp ? (authBy === 'email' ? '<label>Phone number <span class="pwhint">for order updates by text</span><input id="abContact" type="tel" autocomplete="tel" placeholder="024 123 4567" required></label>' : '<label>Email <span class="pwhint">for order updates and receipts</span><input id="abContact" type="email" autocomplete="email" required></label>') : ''}
        ${isReset ? '' : isUp ? pwPair('abPass', 'abPass2', 'Password') : pwField('abPass', 'Password', 'current-password')}
        <button class="go" type="submit">${isReset ? 'Send me a code' : isUp ? 'Create account' : 'Sign in'}</button>
        <div class="msg" id="abMsg" aria-live="polite"></div>
        ${isReset ? '<button type="button" class="lnk" data-m="in">Back to sign in</button>' : isUp ? '<p style="font-size:13px">We send a code to confirm it’s you.</p>' : '<button type="button" class="lnk" data-m="reset">Forgot your password?</button>'}
      </form></div>`;
    box.querySelectorAll('[data-m]').forEach(b => b.onclick = () => { authMode = b.dataset.m; renderAuth(); });
    box.querySelectorAll('[data-by]').forEach(b => b.onclick = () => { authBy = b.dataset.by; renderAuth(); });
    const msg = document.getElementById('abMsg');
    wirePw(box);
    document.getElementById('abForm').onsubmit = async e => {
      e.preventDefault();
      const p2 = document.getElementById('abPass2');
      if (p2 && p2.value !== document.getElementById('abPass').value) { msg.className = 'msg err'; msg.textContent = 'The two passwords don’t match.'; p2.focus(); return; }
      const raw = document.getElementById('abId').value.trim();
      const idObj = authBy === 'email' ? { email: raw.toLowerCase() } : { phone: normPhone(raw) };
      if (authBy === 'phone' && !/^\+\d{9,15}$/.test(idObj.phone)) { msg.className = 'msg err'; msg.textContent = 'Enter a valid phone number, e.g. 024 123 4567.'; return; }
      const btn = e.target.querySelector('.go'); btn.disabled = true; msg.className = 'msg'; msg.textContent = 'One moment…';
      try {
        if (isReset) {
          if (idObj.email) {
            const { error } = await sb.auth.resetPasswordForEmail(idObj.email, { redirectTo: location.origin + '/?reset=1' });
            if (error) throw error;
            msg.className = 'msg'; msg.innerHTML = 'We sent a link to <b>' + escH(idObj.email) + '</b>. Open it on this phone or computer to choose a new password.'; btn.disabled = false; return;
          }
          const { error } = await sb.auth.signInWithOtp({ ...idObj, options: { shouldCreateUser: false } });
          if (error) throw error;
          pending = { kind: 'reset', ...idObj }; renderAuth(); return;
        }
        const password = document.getElementById('abPass').value;
        if (isUp) {
          const first = document.getElementById('abFirst').value.trim(), last = document.getElementById('abLast').value.trim();
          const name = (first + ' ' + last).trim();
          const contactRaw = document.getElementById('abContact').value.trim();
          const contact = authBy === 'email' ? { contact_phone: normPhone(contactRaw) } : { contact_email: contactRaw.toLowerCase() };
          if (authBy === 'email' && !/^\+\d{9,15}$/.test(contact.contact_phone)) { msg.className = 'msg err'; msg.textContent = 'Enter a valid phone number for order updates, e.g. 024 123 4567.'; btn.disabled = false; return; }
          const { data, error } = await sb.auth.signUp({ ...idObj, password, options: { data: { name, first_name: first, last_name: last, ...contact }, emailRedirectTo: location.origin + '/?welcome=1' } });
          if (error) throw error;
          if (data.session) { location.hash = '#account'; location.reload(); return; }
          if (data.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) throw new Error('already registered');
          pending = { kind: 'signup', ...idObj }; renderAuth(); return;
        }
        const { error } = await sb.auth.signInWithPassword({ ...idObj, password });
        if (error) {
          if (/not confirmed/i.test(error.message)) {
            await sb.auth.resend(idObj.email ? { type: 'signup', email: idObj.email } : { type: 'sms', phone: idObj.phone });
            pending = { kind: 'signup', ...idObj }; renderAuth(); return;
          }
          throw error;
        }
        location.hash = '#account'; location.reload();
      } catch (err) { msg.className = 'msg err'; msg.textContent = friendly(err.message); btn.disabled = false; }
    };
  }

  // ================= live delivery map =================
  let leafletP = null;
  const loadLeaflet = () => leafletP || (leafletP = new Promise((res, rej) => {
    const css = document.createElement('link'); css.rel = 'stylesheet'; css.href = 'https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.css'; document.head.appendChild(css);
    const js = document.createElement('script'); js.src = 'https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.js'; js.onload = () => res(window.L); js.onerror = rej; document.head.appendChild(js);
  }));
  const MAP_CSS = `.livemap{margin:14px 0 4px;border-radius:16px;overflow:hidden;border:1px solid var(--line,#e3e8f0);background:#eef1f6}
  .livemap .lm-map{height:260px}.livemap .lm-cap{display:flex;align-items:center;gap:10px;padding:10px 14px;font-size:14px;background:#fff}
  .livemap .lm-dot{width:10px;height:10px;border-radius:50%;background:#18c4b0;box-shadow:0 0 0 0 #18c4b088;animation:lmPulse 1.6s infinite}
  @keyframes lmPulse{70%{box-shadow:0 0 0 10px #18c4b000}100%{box-shadow:0 0 0 0 #18c4b000}}
  .lm-rider{font-size:26px;line-height:1;filter:drop-shadow(0 3px 4px #0005)}`;
  const ago = ms => { const s = Math.max(0, Math.round((Date.now() - ms) / 1000)); return s < 60 ? s + ' s ago' : Math.round(s / 60) + ' min ago'; };
  function mountMap(el) {
    el.dataset.m = '1';
    if (!document.getElementById('mapCss')) { const st = document.createElement('style'); st.id = 'mapCss'; st.textContent = MAP_CSS; document.head.appendChild(st); }
    const ref = el.dataset.ref; let map = null, marker = null, timer = null, first = true;
    const tick = async () => {
      if (!document.body.contains(el)) { clearInterval(timer); return; }
      let live = null;
      try { const { data } = await sb.rpc('get_track', { p_ref: ref }); live = data && data.live; } catch (e) {}
      if (!live || !live.on) { el.hidden = true; return; }
      el.hidden = false;
      if (live.lat == null) { el.innerHTML = '<div class="lm-cap"><span class="lm-dot"></span>Live tracking is on. Your rider will appear here once they set off.</div>'; map = null; return; }
      const L = await loadLeaflet();
      if (!map) {
        el.innerHTML = '<div class="lm-map"></div><div class="lm-cap"><span class="lm-dot"></span><span class="lm-txt"></span></div>';
        map = L.map(el.querySelector('.lm-map'), { zoomControl: true, attributionControl: true }).setView([live.lat, live.lng], 15);
        L.tileLayer('https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png', { maxZoom: 19, subdomains: 'abcd', attribution: '&copy; OpenStreetMap contributors &copy; CARTO' }).addTo(map);
        marker = L.marker([live.lat, live.lng], { icon: L.divIcon({ className: '', html: '<div class="lm-rider">🛵</div>', iconSize: [30, 30], iconAnchor: [15, 15] }) }).addTo(map);
        first = false;
      } else { marker.setLatLng([live.lat, live.lng]); map.panTo([live.lat, live.lng], { animate: true }); }
      el.querySelector('.lm-txt').textContent = 'Your rider is on the way · updated ' + ago(live.at);
    };
    tick(); timer = setInterval(tick, 10000);
  }

  // ================= admin: live tracking controls =================
  const LIVE_CSS = `.livebox{margin-top:14px;padding:14px;border-radius:14px;background:linear-gradient(135deg,#eef4ff,#f4efff);border:1px solid #dcd6ff}
  .livebox h4{margin:0 0 6px}.livebox .lb-row{display:flex;gap:8px;flex-wrap:wrap;margin-top:8px}
  .livebox input{width:100%;font:13px monospace;padding:8px;border:1px solid #d5dbe6;border-radius:10px;background:#fff}`;
  async function mountLive(el) {
    el.dataset.m = '1';
    if (!document.getElementById('liveCss')) { const st = document.createElement('style'); st.id = 'liveCss'; st.textContent = LIVE_CSS; document.head.appendChild(st); }
    const ref = el.dataset.live;
    const draw = async () => {
      const [{ data: link }, { data: tr }] = await Promise.all([
        sb.from('driver_links').select('token,active').eq('ref', ref).maybeSingle(),
        sb.from('track').select('data').eq('ref', ref).maybeSingle()]);
      const live = tr && tr.data && tr.data.live;
      if (link && link.active) {
        const url = location.origin + '/driver.html#' + ref + '.' + link.token;
        const wa = 'https://wa.me/?text=' + encodeURIComponent('Highno28 delivery ' + ref + ': open this link and tap Start to share your location with the customer: ' + url);
        el.innerHTML = `<h4>🛵 Live map tracking is on</h4><div class="muted">${live && live.at ? 'Rider last seen ' + ago(live.at) + '.' : 'Waiting for the rider to open the link and tap Start.'} The customer sees the rider on a map.</div>
          <input readonly value="${escH(url)}" aria-label="Driver link"><div class="lb-row"><button type="button" class="btn" data-lb="copy">Copy driver link</button><a class="btn" href="${wa}" target="_blank" rel="noopener">Send on WhatsApp</a><button type="button" class="btn danger" data-lb="stop">Stop live tracking</button></div>`;
      } else {
        el.innerHTML = `<h4>🛵 Live map tracking</h4><div class="muted">Create a link for the rider. When they open it on their phone and tap Start, the customer sees them moving on a map.</div><div class="lb-row"><button type="button" class="btn pri" data-lb="start">Start live tracking</button></div>`;
      }
      el.querySelectorAll('[data-lb]').forEach(b => b.onclick = async () => {
        const a = b.dataset.lb; b.disabled = true;
        try {
          if (a === 'copy') { const inp = el.querySelector('input'); inp.select(); try { await navigator.clipboard.writeText(inp.value); } catch (e) { document.execCommand('copy'); } b.textContent = 'Copied'; setTimeout(() => { b.textContent = 'Copy driver link'; b.disabled = false; }, 1500); return; }
          const { error } = await sb.rpc(a === 'start' ? 'start_live' : 'stop_live', { p_ref: ref });
          if (error) throw error;
          await draw();
        } catch (e) { b.disabled = false; alert(e.message || 'Something went wrong'); }
      });
    };
    try { await draw(); } catch (e) { el.innerHTML = '<div class="muted">Live tracking is unavailable right now.</div>'; }
  }

  // watch the page for maps, driver-link panels and the account box
  const scan = () => {
    document.querySelectorAll('.livemap:not([data-m])').forEach(mountMap);
    if (isAdminPage) document.querySelectorAll('.livebox:not([data-m])').forEach(mountLive);
    const ab = document.getElementById('authBox'); if (ab && !ab.dataset.m) { ab.dataset.m = '1'; ready.then(renderAuth); }
  };
  if (isAdminPage) window.H28_live = true;
  const startScan = () => { scan(); new MutationObserver(scan).observe(document.body, { childList: true, subtree: true }); };
  if (document.body) startScan(); else document.addEventListener('DOMContentLoaded', startScan);

  window.claude = {
    use: async name => {
      const state = await ready;
      if (state === 'signin') return new Promise(() => {}); // wait on the sign-in form
      if (name === 'db') return db;
      if (name === 'user') return userApi;
      if (name === 'assets') return isAdminPage ? assets : null;
      return null;
    }
  };
})();
