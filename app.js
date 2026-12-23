// Test page: Google sign-in, then calls the api functions (read only).
// The publishable key is public by design; access is decided by the database.
const SUPABASE_URL = 'https://htchaucctyjirvuvejmj.supabase.co';
const SUPABASE_KEY = 'sb_publishable_uFMvWba9-gaCQh-RCGhPNQ_aCV3oxyZ';

const sb = supabase.createClient(SUPABASE_URL, SUPABASE_KEY, {
  db: { schema: 'api' },
  auth: { flowType: 'pkce', persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
});

const out = document.getElementById('out');

function el(tag, text, cls) {
  const e = document.createElement(tag);
  if (text !== undefined) e.textContent = text;
  if (cls) e.className = cls;
  return e;
}

function block(title, data, isErr) {
  out.appendChild(el('h3', title));
  out.appendChild(el('pre', typeof data === 'string' ? data : JSON.stringify(data, null, 2), isErr ? 'err' : ''));
}

async function call(fn, args) {
  const { data, error } = await sb.rpc(fn, args || {});
  if (error) throw new Error(error.message);
  return data;
}

async function render() {
  out.textContent = '';
  const { data: { session } } = await sb.auth.getSession();

  if (!session) {
    const b = el('button', 'Se connecter avec Google');
    b.onclick = () => sb.auth.signInWithOAuth({
      provider: 'google',
      options: { redirectTo: window.location.origin + window.location.pathname }
    });
    out.appendChild(b);
    return;
  }

  out.appendChild(el('p', 'Connecté : ' + session.user.email));
  const so = el('button', 'Se déconnecter');
  so.onclick = async () => { await sb.auth.signOut(); render(); };
  out.appendChild(so);

  try {
    const me = await call('me');
    block('me()', me);
    if (me.entities.length) block('lookups(' + me.entities[0].entity + ')', await call('lookups', { p_entity: me.entities[0].entity }));
    for (const w of me.widgets.slice(0, 3)) {
      try { block('widget: ' + w.label, await call('widget', { p_widget_key: w.widget_key || w.key })); }
      catch (e) { block('widget: ' + w.label, e.message, true); }
    }
  } catch (e) {
    block('Erreur', e.message, true);
  }
}

sb.auth.onAuthStateChange(() => setTimeout(render, 0));
render();
