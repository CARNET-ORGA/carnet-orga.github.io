// Branchement du Vestiaire sur Supabase : connexion, données, fichiers. L'application ne démarre qu'une fois la personne connectée.
(() => {
  const C = window.RMBB_CONFIG, sb = window.supabase.createClient(C.url, C.key, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false } });
  const R = (window.RMBB = { me: null }), esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => "&#" + c.charCodeAt(0) + ";");
  const uuid = () => crypto.randomUUID();

  // ---------- données ----------
  const subs = new Map();
  async function rowsOf(col) {
    const out = []; for (let from = 0; ; from += 1000) { const { data, error } = await sb.from("docs").select("id,data").eq("col", col).order("id").range(from, from + 999); if (error) throw error; out.push(...data); if (data.length < 1000) return out; }
  }
  const snap = (rows) => ({ metadata: { fromCache: false }, docs: rows.map((r) => ({ id: r.id, data: () => r.data })) });
  function refresh(col, wait = 80) {
    const s = subs.get(col); if (!s) return; clearTimeout(s.timer);
    s.timer = setTimeout(async () => { const n = ++s.n; try { const r = await rowsOf(col); if (n === s.n) s.l.forEach((x) => x.cb(snap(r))); } catch (e) { if (n === s.n) s.l.forEach((x) => { if (!x.ok) x.er?.(e); }); } }, wait);
  }
  const check = ({ error }) => { if (error) throw error; };
  const db = {
    collection: (col) => ({
      onSnapshot(cb, er) {
        if (!subs.has(col)) subs.set(col, { l: new Set(), n: 0, timer: 0 });
        const s = subs.get(col), x = { cb: (v) => { x.ok = true; cb(v); }, er, ok: false }; s.l.add(x); refresh(col, 0);
        return () => s.l.delete(x);
      },
      async add(data) { const id = uuid().replace(/-/g, "").slice(0, 20); await db.doc(col + "/" + id).set(data); return { id }; },
    }),
    doc: (path) => {
      const z = path.lastIndexOf("/"), col = path.slice(0, z), id = path.slice(z + 1);
      return {
        async set(data) { data = JSON.parse(JSON.stringify(data)); check(R.me.role === "joueuse" ? await sb.from("docs").insert({ col, id, data }) : await sb.from("docs").upsert({ col, id, data })); refresh(col); },
        async delete() { check(await sb.from("docs").delete().eq("col", col).eq("id", id)); refresh(col); },
      };
    },
  };
  function live() {
    sb.channel("carnet").on("postgres_changes", { event: "*", schema: "public", table: "docs" }, (p) => refresh((p.new && p.new.col) || (p.old && p.old.col), 250)).subscribe();
    let hid = 0; document.addEventListener("visibilitychange", () => { if (document.hidden) hid = Date.now(); else if (Date.now() - hid > 20000) for (const c of subs.keys()) refresh(c); });
  }

  // ---------- fichiers ----------
  // Un fichier est désigné par « casier/chemin » ; l'adresse réelle est signée par le serveur et expire.
  const BLANK = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", urls = new Map(), wait = new Set(); let sTimer = 0;
  const cut = (id) => { const i = id.indexOf("/"); return [id.slice(0, i), id.slice(i + 1)]; };
  const known = (id) => { const u = urls.get(id); return u && u.t > Date.now() ? u.u : ""; };
  async function sign(ids) {
    const by = {}; for (const id of ids) { const [b, p] = cut(id); if (b === "medias" || b === "documents") (by[b] = by[b] || []).push(p); }
    for (const b in by) { const { data } = await sb.storage.from(b).createSignedUrls(by[b], 6 * 3600); (data || []).forEach((x) => { if (x.signedUrl) urls.set(b + "/" + x.path, { u: x.signedUrl, t: Date.now() + 5 * 3600e3 }); }); }
  }
  R.src = (id) => {
    if (!id) return ""; if (id.startsWith("data:")) return id; const u = known(id); if (u) return u;
    wait.add(id); clearTimeout(sTimer); sTimer = setTimeout(async () => { const l = [...wait]; wait.clear(); try { await sign(l); } catch {} l.forEach(show); }, 30); return BLANK + "#" + id;
  };
  function show(id) { const u = known(id); if (u) document.querySelectorAll("img,video").forEach((e) => { const s = e.getAttribute("src") || "", k = BLANK + "#" + id; if (s === k || s.startsWith(k + "#")) e.setAttribute("src", u + s.slice(k.length)); }); }
  R.url = async (id) => { if (!id || id.startsWith("data:")) return id; if (!known(id)) await sign([id]); const u = known(id); if (!u) throw new Error("fichier"); return u; };
  const EXT = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "application/pdf": "pdf", "video/mp4": "mp4", "video/quicktime": "mov", "video/webm": "webm" };
  async function put(bucket, dir, blob) {
    const ext = EXT[blob.type]; if (!ext) throw { code: "unsupported_type", message: "ce type de fichier n'est pas accepté." };
    const path = dir + uuid() + "." + ext; check(await sb.storage.from(bucket).upload(path, blob, { contentType: blob.type, cacheControl: "31536000" })); return bucket + "/" + path;
  }
  const assets = {
    async upload(blob, o = {}) { const b = o.type && !blob.type ? new Blob([blob], { type: o.type }) : blob; return { id: await put(o.box === "documents" || o.box === "medical" ? "documents" : "medias", o.box === "documents" ? "staff/" : o.box === "medical" ? "medical/" : "", b), sizeBytes: b.size, contentType: b.type }; },
    async delete(id) { const [b, p] = cut(id); if (b === "medias" || b === "documents") check(await sb.storage.from(b).remove([p])); },
  };
  window.claude = { use: async (n) => (n === "db" ? db : n === "assets" && R.me && R.me.role === "staff" ? assets : null) };

  // ---------- joueuse ----------
  R.code = async () => { const { data } = await sb.rpc("mon_code"); return data || ""; };
  R.deposer = async (file, type, kind) => { const id = await put("documents", R.me.uid + "/", file); const { error } = await sb.rpc("deposer", { p_fichier: id, p_nom: file.name.replace(/\.\w{2,5}$/, ""), p_taille: file.size, p_type: type, p_demande: kind }); if (error) { sb.storage.from("documents").remove([cut(id)[1]]); throw error; } refresh("codes/docs/items", 0); };
  R.retirer = async (id) => { check(await sb.rpc("retirer", { p_fichier: id })); try { await assets.delete(id); } catch {} refresh("codes/docs/items", 0); };
  R.coordonnees = async (t, m) => { check(await sb.rpc("mes_coordonnees", { p_tel: t, p_mail: m })); refresh("codes/tel/items", 0); };

  // Places pour un match (joueuses et staff) : le serveur enregistre la demande au nom de la personne connectée
  R.prevenir = async (slot, ty, min, mo) => { check(await sb.rpc("prevenir_absence", { p_slot: slot, p_type: ty, p_min: min || 0, p_motif: mo || "" })); refresh("absp", 0); };
  R.periode = async (du, au, mo, suppr) => { check(await sb.rpc("prevenir_periode", { p_du: du, p_au: au, p_motif: mo, p_suppr: suppr })); refresh("absp", 0); };
  R.infoLue = async (id) => { check(await sb.rpc("info_lue", { p_id: id })); refresh("infos", 0); };
  R.places = async (m, fam, pub) => { check(await sb.rpc("demander_places", { p_match: m, p_famille: fam, p_public: pub })); refresh("places", 0); };

  // ---------- notifications ----------
  const notif = async (body) => { const { data, error } = await sb.functions.invoke("notif", { body }); if (error) { let m = ""; try { m = (await error.context.json()).error; } catch {} throw { msg: m }; } return data; };
  const iOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const pret = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  const abo = async () => { const r = await navigator.serviceWorker.getRegistration(); return r ? r.pushManager.getSubscription() : null; };
  const inscrire = (x) => { const j = x.toJSON(); return notif({ action: "abonner", endpoint: j.endpoint, p256dh: j.keys.p256dh, auth: j.keys.auth }); };
  R.notif = {
    // "on" activées, "off" à activer, "refus" bloquées dans les réglages, "ios" carnet à mettre sur l'écran d'accueil, "non" impossible ici
    async etat() { if (!pret()) return iOS ? "ios" : "non"; if (Notification.permission === "denied") return "refus"; try { return Notification.permission === "granted" && (await abo()) ? "on" : "off"; } catch { return "non"; } },
    async activer() {
      if ((await Notification.requestPermission()) !== "granted") return this.etat();
      await navigator.serviceWorker.register("sw.js"); const r = await navigator.serviceWorker.ready, { cle } = await notif({ action: "cle" });
      const k = Uint8Array.from(atob(cle.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0)); let x = await r.pushManager.getSubscription();
      if (!x) x = await r.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: k });
      try { await inscrire(x); } catch (e) { try { await x.unsubscribe(); } catch {} throw e; } return "on";
    },
    async couper() { const x = pret() && (await abo()); if (!x) return; try { await notif({ action: "desabonner", endpoint: x.endpoint }); } finally { await x.unsubscribe(); } },
    async rappeler() { if (pret() && Notification.permission === "granted") { const x = await abo(); if (x) await inscrire(x); } },
    essai: () => notif({ action: "essai" }), tache: (id) => notif({ action: "tache", id }), info: (id) => notif({ action: "info", id }).then((d) => d.recues || 0), actives: (tm) => notif({ action: "etat", tm }).then((d) => d.actives), envoyer: (o) => notif({ action: "envoyer", ...o }).then((d) => d.recues),
  };

  // ---------- comptes ----------
  R.profils = async () => { const { data, error } = await sb.from("profils").select("uid,role,adm,n,tm,login,no").order("n"); if (error) throw error; return data; };
  // Accès aux parties du Vestiaire : p_uid vide = tout le groupe et les prochains comptes
  R.droits = async (uid, role, no) => check(await sb.rpc("droits_definir", { p_uid: uid, p_role: role, p_no: no }));
  R.droitsDefauts = async () => { const { data, error } = await sb.rpc("droits_defauts"); if (error) throw error; return data || {}; };
  // L'administrateur a changé mes accès : la page se recharge dès qu'aucune fenêtre n'est ouverte
  const droitsSuivis = () => { const voir = async () => { if (document.hidden || document.getElementById("sheet")) return; const { data } = await sb.from("profils").select("no").eq("uid", R.me.uid).maybeSingle(); if (data && [...(data.no || [])].sort().join() !== [...(R.me.no || [])].sort().join() && !document.getElementById("sheet")) location.reload(); }; document.addEventListener("visibilitychange", () => voir().catch(() => {})); setInterval(() => voir().catch(() => {}), 90000); };
  R.acces = async (body) => { const { data, error } = await sb.functions.invoke("acces", { body }); if (error) { let m = ""; try { m = (await error.context.json()).error; } catch {} throw { msg: m || "l'opération a échoué, réessaie" }; } return data; };
  // Le code est vérifié par la fonction « entree », qui compte les essais et rend une connexion
  async function entree(body) {
    const { data, error } = await sb.functions.invoke("entree", { body }); if (!error) return data;
    let m = {}; try { m = await error.context.json(); } catch {} throw { status: (error.context && error.context.status) || 0, msg: m.error || "", attente: m.attente || 0 };
  }
  const brancher = async (d) => check(await sb.auth.setSession({ access_token: d.access_token, refresh_token: d.refresh_token }));
  R.motDePasse = async (p) => { await brancher(await entree({ action: "changer", code: p })); };
  // Accueil par le nom : l'appareil de l'administrateur retient son nom ({ uid, n, login }) ; son code est demandé à chaque ouverture.
  const moi = (v) => { try { if (v === undefined) return JSON.parse(localStorage.getItem("carnet:moi") || "null"); if (v) localStorage.setItem("carnet:moi", JSON.stringify(v)); else localStorage.removeItem("carnet:moi"); } catch {} return null; };
  // Vrai tant que l'onglet reste ouvert : recharger la page ne redemande pas le code
  const ouvert = (v) => { try { if (v === undefined) return sessionStorage.getItem("carnet:ouvert"); if (v) sessionStorage.setItem("carnet:ouvert", v); else sessionStorage.removeItem("carnet:ouvert"); } catch {} return null; };
  R.sortir = async () => { ouvert(""); if (R.me && R.me.role === "joueuse") try { await R.notif.couper(); } catch {} try { localStorage.removeItem("carnet:joueuse"); } catch {} try { await sb.auth.signOut({ scope: "local" }); } catch {} location.reload(); };
  // Reprise d'une sauvegarde : envoi des fichiers puis des données
  R.reprendre = async (file, say) => {
    const buf = new Uint8Array(await file.arrayBuffer()), dv = new DataView(buf.buffer), files = new Map(), td = new TextDecoder(); let o = 0;
    while (o + 30 < buf.length && dv.getUint32(o, true) === 0x04034b50) { const size = dv.getUint32(o + 18, true), nl = dv.getUint16(o + 26, true), el = dv.getUint16(o + 28, true), a = o + 30 + nl + el; files.set(td.decode(buf.subarray(o + 30, o + 30 + nl)), buf.subarray(a, a + size)); o = a + size; }
    if (!files.has("donnees.json")) throw { msg: "Ce fichier n'est pas une sauvegarde du Vestiaire." };
    const head = JSON.parse(td.decode(files.get("donnees.json"))); if (head.app !== "carnet-rmbb") throw { msg: "Ce fichier n'est pas une sauvegarde du Vestiaire." };
    const mine = new Set((head.data["codes/docs/items"] || []).flatMap((d) => (d.data.files || []).map((f) => f.id))), map = {}; let bad = 0;
    for (const [i, f] of head.files.entries()) { say(`Fichier ${i + 1} sur ${head.files.length}…`); try { map[f.id] = await put(mine.has(f.id) ? "documents" : "medias", mine.has(f.id) ? "staff/" : "", new Blob([files.get(f.name)], { type: f.type })); } catch { bad++; } }
    let txt = JSON.stringify(head.data); for (const k in map) txt = txt.split('"' + k + '"').join('"' + map[k] + '"');
    const data = JSON.parse(txt), rows = []; for (const col in data) for (const d of data[col]) { let v = d.data; if (col === "codes" && d.id === "staff") v = { on: false, list: (v.list || []).map((p) => ({ n: p.n })) }; rows.push({ col, id: d.id, data: v }); }
    for (let i = 0; i < rows.length; i += 50) { say(`Données : ${Math.min(i + 50, rows.length)} sur ${rows.length}…`); check(await sb.from("docs").upsert(rows.slice(i, i + 50))); }
    return { n: rows.length, f: head.files.length - bad, bad };
  };

  // ---------- connexion ----------
  let EN = false; try { EN = localStorage.getItem("carnet:langue") === "en"; } catch {}
  const L = (fr, en) => (EN ? en : fr), slug = (s) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim().replace(/[^a-z0-9]+/g, "");
  const langues = () => `<div class="lang" role="group" aria-label="Langue / Language"><button type="button" data-l="fr" lang="fr" aria-pressed="${!EN}">Français</button><button type="button" data-l="en" lang="en" aria-pressed="${EN}">English</button></div>`;
  const choixLangue = (d, suite) => d.querySelectorAll("[data-l]").forEach((b) => (b.onclick = () => { EN = b.dataset.l === "en"; try { localStorage.setItem("carnet:langue", EN ? "en" : "fr"); } catch {} suite(); }));
  const raison = (e) => { const mn = Math.max(1, Math.ceil((e.attente || 60) / 60)); return e.status === 429 ? L(`Trop d'essais. Réessaie dans ${mn} min.`, `Too many attempts. Try again in ${mn} min.`) : e.status === 400 ? L("Identifiant ou code incorrect.", "Wrong user name or code.") : L("Connexion impossible. Vérifie ton réseau.", "Unable to connect. Check your network."); };
  async function entrer(id, code) { try { await brancher(await entree({ action: "entrer", id, code })); } catch (e) { return e && e.status !== undefined ? e : { status: 0 }; } const { data } = await sb.auth.getSession(); ouvert(data.session ? data.session.user.id : ""); start(); return null; }
  // Page d'accueil : choix de l'espace, puis identification. Le compte décide de ce qu'on voit, pas le bouton touché.
  let esp = "";
  const titre = () => esp === "joueuses" ? L("Espace joueuses", "Player space") : L("Espace staff", "Staff space");
  function portail(msg) {
    document.getElementById("login")?.remove(); const d = document.createElement("div"); d.className = "lock"; d.id = "login"; esp = "";
    d.innerHTML = `<div class="code-box login"><img src="${esc(window.RMBB_LOGO || "")}" alt="Logo du club" width="130" height="130"><h2>${L("Bienvenue", "Welcome")}</h2><div class="sub" style="margin:0">${L("Choisis ton espace.", "Choose your space.")}</div>
      <div class="error" ${msg ? "" : "hidden"} role="alert">${esc(msg || "")}</div>
      <button type="button" class="btn primary esp" data-esp="staff">${L("Espace staff", "Staff space")}</button><button type="button" class="btn primary esp esp-j" data-esp="joueuses">${L("Espace joueuses", "Player space")}</button>
      ${langues()}</div>`;
    document.body.appendChild(d); document.documentElement.lang = EN ? "en" : "fr";
    choixLangue(d, () => portail(msg));
    d.querySelectorAll("[data-esp]").forEach((b) => (b.onclick = () => { esp = b.dataset.esp; const m = moi(); if (m && m.login) accueil(m); else login(); }));
  }
  function accueil(m, saisie) {
    document.getElementById("login")?.remove(); const d = document.createElement("div"); d.className = "lock"; d.id = "login";
    d.innerHTML = `<form class="code-box login"><img src="${esc(window.RMBB_LOGO || "")}" alt="Logo du club" width="130" height="130"><h2>${titre()}</h2>
      <button type="button" class="btn primary" id="lg-moi">${esc(m.n)}</button>
      <div id="lg-code" hidden style="width:100%"><input type="text" autocomplete="username" value="${esc(m.login)}" hidden><div class="field"><label for="lg-p">${L("Code", "Code")}</label><input id="lg-p" type="password" autocomplete="current-password"></div></div>
      <div class="error" hidden role="alert"></div><button class="btn primary" id="lg-go" hidden>${L("Entrer", "Sign in")}</button>
      <button type="button" class="btn" id="lg-autre" style="width:100%;justify-content:center">${L("Autre personne", "Someone else")}</button>
      <button type="button" class="btn" id="lg-ret" style="width:100%;justify-content:center">${L("← Accueil", "← Home")}</button>
      ${langues()}
      <button type="button" class="btn" id="lg-oubli" style="border:0;background:transparent;font-weight:500">${L("Oublier mon nom sur cet appareil", "Forget my name on this device")}</button></form>`;
    document.body.appendChild(d); document.documentElement.lang = EN ? "en" : "fr";
    const f = d.querySelector("form"), q = (x) => d.querySelector(x), err = q(".error");
    q("#lg-moi").onclick = () => { const h = document.createElement("strong"); h.textContent = m.n; h.style.fontSize = "1.15rem"; q("#lg-moi").replaceWith(h); q("#lg-code").hidden = false; q("#lg-go").hidden = false; q("#lg-p").focus(); };
    // Changer de langue garde le code en cours de saisie
    choixLangue(d, () => accueil(m, q("#lg-moi") ? undefined : q("#lg-p").value));
    if (saisie !== undefined) { q("#lg-moi").click(); q("#lg-p").value = saisie; }
    f.onsubmit = async (e) => {
      e.preventDefault(); const b = q("#lg-go"), p = q("#lg-p").value; if (!p) return; b.disabled = true; err.hidden = true;
      const error = await entrer(m.login, p); if (!error) return;
      b.disabled = false; err.hidden = false; err.textContent = error.status === 400 ? L("Code incorrect.", "Wrong code.") : raison(error); q("#lg-p").select();
    };
    q("#lg-autre").onclick = () => login(); q("#lg-ret").onclick = () => portail();
    q("#lg-oubli").onclick = async (e) => {
      const b = e.target; if (!b.dataset.ok) { b.dataset.ok = "1"; b.textContent = L("Confirmer ?", "Confirm?"); return; }
      b.disabled = true; try { await sb.auth.signOut({ scope: "local" }); } catch {} moi(null); ouvert(""); portail();
    };
  }
  function login(msg) {
    document.getElementById("login")?.remove(); const d = document.createElement("div"); d.className = "lock"; d.id = "login";
    d.innerHTML = `<form class="code-box login"><img src="${esc(window.RMBB_LOGO || "")}" alt="Logo du club" width="130" height="130"><h2>${titre()}</h2>
      <div class="field"><label for="lg-n">${L("Identifiant", "User name")}</label><input id="lg-n" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" placeholder="${L("ex. : dmarie", "e.g. dmarie")}"><div class="sub" style="margin:4px 0 0">${L("Première lettre du nom, puis prénom. Marie Dupont : dmarie", "First letter of your last name, then your first name. Marie Dupont: dmarie")}</div></div>
      <div class="field"><label for="lg-p">${L("Code", "Code")}</label><input id="lg-p" type="password" autocomplete="current-password"></div>
      <div class="error" ${msg ? "" : "hidden"} role="alert">${esc(msg || "")}</div><button class="btn primary">${L("Entrer", "Sign in")}</button>
      <div class="sub" style="margin:0">${L("Code oublié ? Demande-en un nouveau à ton coach.", "Forgot your code? Ask your coach for a new one.")}</div>
      <button type="button" class="btn" id="lg-ret" style="width:100%;justify-content:center">${L("← Accueil", "← Home")}</button>${langues()}</form>`;
    document.body.appendChild(d); document.documentElement.lang = EN ? "en" : "fr";
    choixLangue(d, () => login());
    d.querySelector("#lg-ret").onclick = () => portail();
    const f = d.querySelector("form"), err = d.querySelector(".error");
    f.onsubmit = async (e) => {
      e.preventDefault(); const b = f.querySelector(".primary"), n = f.querySelector("#lg-n").value.trim(), p = f.querySelector("#lg-p").value; if (!n || !p) return; b.disabled = true;
      const error = await entrer(n.includes("@") ? n.toLowerCase() : slug(n), p);
      if (error) { b.disabled = false; err.hidden = false; err.textContent = raison(error); }
    };
  }
  // ---------- messagerie : bulle flottante en bas à droite ----------
  // Conversations : « tous » (tout le monde), « staff » (staff seulement), « p:uidA:uidB » (à deux). La base ne laisse lire que ses propres conversations.
  R.msg = {
    groupes: async () => { const { data, error } = await sb.rpc("msg_groupes"); if (error) throw error; return (data || []).map((x) => (typeof x === "string" ? x : x.msg_groupes)).filter(Boolean); },
    annuaire: async () => { const { data, error } = await sb.rpc("msg_annuaire"); if (error) throw error; return data || []; },
    lire: async (depuis) => { const { data, error } = await sb.rpc("msg_lire", { p_depuis: depuis || null }); if (error) throw error; return data || []; },
    envoyer: async (conv, txt) => { const { data, error } = await sb.rpc("msg_envoyer", { p_conv: conv, p_txt: txt }); if (error) throw error; if (data && data.id) try { sb.functions.invoke("notif", { body: { action: "message", id: data.id } }).catch(() => {}); } catch {} return data; },
  };
  function messagerie() {
    if (document.getElementById("msg-bulle")) return;
    const me = R.me, staff = me.role === "staff", KEY = "carnet:msglu:" + me.uid;
    let gens = [], grp = null, msgs = [], dernier = null, ouvert = false, conv = null, minuteur = 0, charge = false, vu = false;
    let lu = {}; try { lu = JSON.parse(localStorage.getItem(KEY) || "null"); } catch {}
    if (!lu) lu = {};
    const garder = () => { try { localStorage.setItem(KEY, JSON.stringify(lu)); } catch {} };
    const prenom = (n) => String(n || "").trim().split(/\s+/)[0] || "?";
    const privee = (uid) => "p:" + [me.uid, uid].sort().join(":");
    const autreDe = (c) => c.slice(2).split(":").find((x) => x !== me.uid);
    const qui = (uid) => gens.find((g) => g.uid === uid);
    const GRP = { "g:sport": [L("Staff technique", "Technical staff"), L("Pôle sportif", "Sports staff"), "🏀"], "g:adm": [L("Staff administratif", "Administrative staff"), L("Pôle administratif", "Administration"), "🗂️"], "g:med": [L("Staff médical", "Medical staff"), L("Pôle médical", "Medical staff"), "🩺"], "g:medsport": [L("Staff médical + technique", "Medical + technical staff"), L("Pôles médical et sportif", "Medical and sports staff"), "🩺"], "g:sportadm": [L("Staff technique + administratif", "Technical + administrative staff"), L("Pôles sportif et administratif", "Sports staff and administration"), "🤝"], "g:sportjo": [L("Staff technique + joueuses", "Technical staff + players"), L("Pôle sportif et joueuses", "Sports staff and players"), "🏀"] };
    const titre = (c) => (GRP[c] ? GRP[c][0] : c === "tous" ? L("Tout le monde", "Everyone") : c === "staff" ? L("Staff", "Staff") : (qui(autreDe(c)) || {}).n || L("Conversation", "Conversation"));
    const sousTitre = (c) => (GRP[c] ? GRP[c][1] : c === "tous" ? L("Staff et joueuses", "Staff and players") : c === "staff" ? L("Visible par le staff seulement", "Visible to staff only") : (qui(autreDe(c)) || {}).role === "staff" ? "Staff" : L("Joueuse", "Player"));
    const nonLus = (c) => msgs.filter((m) => m.conv === c && m.de !== me.uid && (!lu[c] || m.at > lu[c])).length;
    const heure = (iso) => new Date(iso).toLocaleTimeString(EN ? "en-GB" : "fr-FR", { hour: "2-digit", minute: "2-digit" });
    const jour = (iso) => { const d = new Date(iso), t = new Date(); const y = new Date(); y.setDate(t.getDate() - 1); return d.toDateString() === t.toDateString() ? L("Aujourd'hui", "Today") : d.toDateString() === y.toDateString() ? L("Hier", "Yesterday") : d.toLocaleDateString(EN ? "en-GB" : "fr-FR", { weekday: "long", day: "numeric", month: "long" }); };

    const css = document.createElement("style");
    css.textContent = `
      .fab { bottom: calc(88px + env(safe-area-inset-bottom, 0px)) !important; }
      #msg-bulle { position: fixed; z-index: 40; right: max(16px, env(safe-area-inset-right, 0px)); bottom: calc(18px + env(safe-area-inset-bottom, 0px)); width: 58px; height: 58px; border-radius: 50%; border: 0; background: var(--accent); color: var(--accent-ink, #fff); box-shadow: 0 6px 20px rgba(0,0,0,.25); display: grid; place-items: center; cursor: pointer; }
      #msg-bulle svg { width: 28px; height: 28px; }
      #msg-bulle b { position: absolute; top: -4px; right: -4px; min-width: 22px; height: 22px; padding: 0 6px; border-radius: 11px; background: #d62839; color: #fff; font: 700 .78rem/22px system-ui, sans-serif; text-align: center; border: 2px solid var(--bg, #fff); }
      #msg-bulle b[hidden] { display: none; }
      #msg-pan { position: fixed; z-index: 41; right: max(16px, env(safe-area-inset-right, 0px)); bottom: calc(88px + env(safe-area-inset-bottom, 0px)); width: min(380px, calc(100vw - 32px)); height: min(560px, calc(100dvh - 120px)); background: var(--surface, #fff); color: var(--fg, #0c1a33); border: 1px solid var(--line, #d6dfef); border-radius: 18px; box-shadow: 0 16px 48px rgba(0,0,0,.28); display: flex; flex-direction: column; overflow: hidden; }
      #msg-pan[hidden] { display: none; }
      @media (max-width: 600px) { #msg-pan { inset: calc(env(safe-area-inset-top, 0px) + 8px) 8px calc(84px + env(safe-area-inset-bottom, 0px)) 8px; width: auto; height: auto; } }
      .mp-h { display: flex; align-items: center; gap: 10px; padding: 12px 14px; background: var(--accent); color: var(--accent-ink, #fff); }
      .mp-h strong { flex: 1; font-size: 1.05rem; line-height: 1.2; } .mp-h small { display: block; font-weight: 500; opacity: .85; font-size: .78rem; }
      .mp-h button { background: rgba(255,255,255,.18); color: inherit; border: 0; border-radius: 10px; width: 36px; height: 36px; font-size: 1.1rem; cursor: pointer; flex: none; }
      .mp-b { flex: 1; overflow-y: auto; padding: 8px 10px; overscroll-behavior: contain; }
      .mp-c { display: flex; align-items: center; gap: 10px; width: 100%; text-align: left; padding: 10px 8px; border: 0; border-bottom: 1px solid var(--line, #d6dfef); background: transparent; color: inherit; cursor: pointer; font: inherit; }
      .mp-c .av { width: 40px; height: 40px; border-radius: 50%; display: grid; place-items: center; background: color-mix(in srgb, var(--accent) 14%, transparent); color: var(--accent); font-weight: 700; flex: none; }
      .mp-c span.t { flex: 1; min-width: 0; } .mp-c span.t b { display: block; } .mp-c span.t small { display: block; color: var(--muted, #55627b); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .mp-c i { font-style: normal; background: #d62839; color: #fff; border-radius: 11px; min-width: 22px; height: 22px; padding: 0 6px; font: 700 .78rem/22px system-ui, sans-serif; text-align: center; }
      .mp-sec { font-size: .74rem; text-transform: uppercase; letter-spacing: .05em; color: var(--muted, #55627b); margin: 14px 6px 4px; font-weight: 700; }
      .mp-j { text-align: center; font-size: .75rem; color: var(--muted, #55627b); margin: 12px 0 6px; }
      .mp-m { max-width: 82%; margin: 4px 0; padding: 8px 11px; border-radius: 14px; background: color-mix(in srgb, var(--fg, #000) 7%, transparent); white-space: pre-wrap; overflow-wrap: anywhere; line-height: 1.35; }
      .mp-m.moi { margin-left: auto; background: var(--accent); color: var(--accent-ink, #fff); border-bottom-right-radius: 4px; } .mp-m:not(.moi) { border-bottom-left-radius: 4px; }
      .mp-m small { display: block; font-size: .7rem; opacity: .75; margin-top: 3px; text-align: right; } .mp-m em { display: block; font-style: normal; font-weight: 700; font-size: .78rem; color: var(--accent); margin-bottom: 2px; }
      .mp-f { display: flex; gap: 8px; padding: 10px; border-top: 1px solid var(--line, #d6dfef); align-items: flex-end; }
      .mp-f textarea { flex: 1; resize: none; min-height: 42px; max-height: 120px; border: 1px solid var(--line, #d6dfef); border-radius: 12px; padding: 10px 12px; font: inherit; font-size: 16px; background: var(--bg, #fff); color: inherit; }
      .mp-f button { flex: none; width: 46px; height: 46px; border-radius: 50%; border: 0; background: var(--accent); color: var(--accent-ink, #fff); font-size: 1.2rem; cursor: pointer; }
      .mp-f button:disabled { opacity: .5; }
      .mp-vide { color: var(--muted, #55627b); text-align: center; padding: 30px 16px; }`;
    document.head.appendChild(css);
    const bulle = document.createElement("button");
    bulle.id = "msg-bulle"; bulle.type = "button"; bulle.setAttribute("aria-label", L("Messagerie", "Messages"));
    bulle.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20.5l1.4-4.9A8 8 0 1 1 21 12z"/></svg><b hidden></b>`;
    const pan = document.createElement("section");
    pan.id = "msg-pan"; pan.hidden = true; pan.setAttribute("role", "dialog"); pan.setAttribute("aria-label", L("Messagerie", "Messages"));
    document.body.append(bulle, pan);

    const badge = () => { const n = convs().reduce((a, c) => a + nonLus(c), 0), b = bulle.querySelector("b"); b.hidden = !n; b.textContent = n > 99 ? "99+" : String(n); };
    const groupes = () => ["tous", ...(staff ? ["staff"] : []), ...(grp || [])];
    const convs = () => [...groupes(), ...gens.filter((g) => g.uid !== me.uid).map((g) => privee(g.uid))];
    const dernierDe = (c) => { for (let i = msgs.length - 1; i >= 0; i--) if (msgs[i].conv === c) return msgs[i]; return null; };

    function liste() {
      const ligne = (c) => { const d = dernierDe(c), n = nonLus(c), t = titre(c); return `<button type="button" class="mp-c" data-conv="${esc(c)}"><span class="av" aria-hidden="true">${GRP[c] ? GRP[c][2] : c === "tous" ? "👥" : c === "staff" ? "🔒" : esc(prenom(t)[0].toUpperCase())}</span><span class="t"><b>${esc(t)}</b><small>${d ? esc((d.de === me.uid ? L("Toi", "You") : prenom(d.de_n)) + " : " + d.txt.replace(/\s+/g, " ")) : esc(sousTitre(c))}</small></span>${n ? `<i>${n}</i>` : ""}</button>`; };
      const autres = convs().filter((c) => c.startsWith("p:")).sort((a, b) => ((dernierDe(b) || {}).at || "").localeCompare((dernierDe(a) || {}).at || "") || titre(a).localeCompare(titre(b)));
      const st = autres.filter((c) => (qui(autreDe(c)) || {}).role === "staff"), jo = autres.filter((c) => !st.includes(c));
      const recents = autres.filter((c) => dernierDe(c));
      pan.innerHTML = `<div class="mp-h"><strong>${L("Messagerie", "Messages")}<small>${L("Écris à tout le monde ou à une personne", "Write to everyone or to one person")}</small></strong><button type="button" data-x aria-label="${L("Fermer", "Close")}">✕</button></div>
        <div class="mp-b">${charge ? "" : `<div class="mp-vide">${L("Chargement…", "Loading…")}</div>`}
          ${charge ? `<div class="mp-sec">${L("Groupes", "Groups")}</div>${groupes().map(ligne).join("")}
          ${recents.length ? `<div class="mp-sec">${L("Conversations récentes", "Recent conversations")}</div>${recents.map(ligne).join("")}` : ""}
          ${st.filter((c) => !dernierDe(c)).length ? `<div class="mp-sec">Staff</div>${st.filter((c) => !dernierDe(c)).map(ligne).join("")}` : ""}
          ${jo.filter((c) => !dernierDe(c)).length ? `<div class="mp-sec">${L("Joueuses", "Players")}</div>${jo.filter((c) => !dernierDe(c)).map(ligne).join("")}` : ""}` : ""}
        </div>`;
    }
    function fil() {
      const l = msgs.filter((m) => m.conv === conv); let j = "";
      const corps = l.map((m) => { const dj = jour(m.at), sep = dj !== j ? `<div class="mp-j">${esc(dj)}</div>` : ""; j = dj; const moi = m.de === me.uid; return sep + `<div class="mp-m${moi ? " moi" : ""}">${!moi && !conv.startsWith("p:") ? `<em>${esc(m.de_n)}</em>` : ""}${esc(m.txt)}<small>${heure(m.at)}</small></div>`; }).join("");
      const ancien = pan.querySelector("textarea"), brouillon = ancien && ancien.dataset.conv === conv ? ancien.value : "";
      pan.innerHTML = `<div class="mp-h"><button type="button" data-back aria-label="${L("Retour", "Back")}">‹</button><strong>${esc(titre(conv))}<small>${esc(sousTitre(conv))}</small></strong><button type="button" data-x aria-label="${L("Fermer", "Close")}">✕</button></div>
        <div class="mp-b" id="mp-fil">${corps || `<div class="mp-vide">${L("Pas encore de message. Écris le premier !", "No messages yet. Write the first one!")}</div>`}</div>
        <form class="mp-f"><textarea rows="1" maxlength="2000" data-conv="${esc(conv)}" placeholder="${L("Écris ton message…", "Write your message…")}" aria-label="${L("Message", "Message")}"></textarea><button type="submit" aria-label="${L("Envoyer", "Send")}">➤</button></form>`;
      const ta = pan.querySelector("textarea"), f = pan.querySelector("#mp-fil"); ta.value = brouillon; f.scrollTop = f.scrollHeight;
      const taille = () => { ta.style.height = "auto"; ta.style.height = Math.min(120, ta.scrollHeight) + "px"; }; taille();
      ta.oninput = taille;
      ta.onkeydown = (e) => { if (e.key === "Enter" && !e.shiftKey && !("ontouchstart" in window)) { e.preventDefault(); pan.querySelector("form").requestSubmit(); } };
      pan.querySelector("form").onsubmit = async (e) => {
        e.preventDefault(); const t = ta.value.trim(), b = pan.querySelector(".mp-f button"); if (!t || b.disabled) return;
        b.disabled = true;
        try { const m = await R.msg.envoyer(conv, t); if (m && !msgs.some((x) => x.id === m.id)) msgs.push(m); ta.value = ""; marquer(); fil(); setTimeout(() => pan.querySelector("textarea")?.focus(), 30); }
        catch { b.disabled = false; alert(L("Le message n'est pas parti. Vérifie ta connexion et réessaie.", "The message was not sent. Check your connection and try again.")); }
      };
      if (!("ontouchstart" in window)) ta.focus();
    }
    const marquer = () => { const d = dernierDe(conv); if (d && (!lu[conv] || d.at > lu[conv])) { lu[conv] = d.at; garder(); } badge(); };
    const afficher = () => { if (!ouvert) return; if (conv) { marquer(); fil(); } else liste(); };

    async function relever() {
      try {
        if (!gens.length) gens = await R.msg.annuaire();
        if (!grp) grp = await R.msg.groupes().catch(() => []);
        const n = await R.msg.lire(dernier);
        if (n.length) { for (const m of n) if (!msgs.some((x) => x.id === m.id)) msgs.push(m); msgs.sort((a, b) => a.at.localeCompare(b.at)); dernier = msgs[msgs.length - 1].at; }
        charge = true; badge();
        if (ouvert && (n.length || !vu)) afficher(); vu = true;
      } catch {}
      clearTimeout(minuteur); minuteur = setTimeout(relever, ouvert ? 5000 : document.hidden ? 120000 : 30000);
    }
    bulle.onclick = () => { ouvert = !ouvert; pan.hidden = !ouvert; if (ouvert) { conv = null; vu = false; afficher(); relever(); } };
    pan.onclick = (e) => {
      if (e.target.closest("[data-x]")) { ouvert = false; pan.hidden = true; conv = null; return; }
      if (e.target.closest("[data-back]")) { conv = null; liste(); return; }
      const c = e.target.closest("[data-conv]"); if (c) { conv = c.dataset.conv; marquer(); fil(); }
    };
    document.addEventListener("keydown", (e) => { if (e.key === "Escape" && ouvert) { ouvert = false; pan.hidden = true; conv = null; } });
    document.addEventListener("visibilitychange", () => { if (!document.hidden) relever(); });
    relever();
  }
  async function start() {
    const m = moi()?.login ? moi() : moi(null), { data } = await sb.auth.getSession(), u = data.session && data.session.user;
    if (!u) return portail();
    if (m && m.uid === u.id && ouvert() !== u.id) return portail();
    const { data: p, error } = await sb.from("profils").select("uid,role,adm,n,tm,login,no").eq("uid", u.id).maybeSingle();
    if (error) return portail(L("Connexion impossible. Vérifie ton réseau.", "Unable to connect. Check your network."));
    if (!p) { await sb.auth.signOut({ scope: "local" }); return portail(L("Ce compte n'a pas encore d'accès au Vestiaire.", "This account has no access yet.")); }
    if (p.adm) { const x = { uid: p.uid, n: p.n, login: u.email }; moi(x); if (ouvert() !== u.id) return portail(); }
    R.me = p; R.espace = esp; document.getElementById("login")?.remove(); live(); R.notif.rappeler().catch(() => {});
    const a = document.createElement("script"); a.textContent = document.getElementById("app").textContent; document.body.appendChild(a); if (!p.adm) droitsSuivis(); if (p.adm || !(p.no || []).includes("msg")) try { messagerie(); } catch {}
  }
  start();
})();
