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
      const { error } = await sb.from('track').upsert({ ref: id, data: value, updated_at: new Date().toISOString() });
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
    me: async () => (isAdminPage && adminState && adminState.user ? { name: (adminState.user.email || '').split('@')[0] } : null),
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

  const ready = (async () => {
    if (!isAdminPage) return;
    adminState = await checkAdmin();
    if (!adminState.user) { const wait = () => (document.getElementById('gate') ? gateForm() : setTimeout(wait, 50)); wait(); return 'signin'; }
    const addBtn = () => (document.body ? signOutButton(adminState.user.email) : setTimeout(addBtn, 50)); addBtn();
    return adminState.isAdmin ? 'admin' : 'notadmin';
  })();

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
