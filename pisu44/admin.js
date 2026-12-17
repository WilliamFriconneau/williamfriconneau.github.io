/* Mode admin local PISU 44 (uniquement chargé dans /pisu44new/ et /pisu44/actuelle.html, jamais dans /sdis44/).
   Stockage hors ligne IndexedDB, verrou local par empreinte salée PBKDF2-SHA-256 (aucune authentification serveur),
   édition Fiche / Logigramme / Protocole, création (vide, modèle, copie), historique, retour à l'original, import/export JSON vérifié. */
(() => {
  "use strict";

  const DB_NAME = "pisu44-admin-v1";
  const DB_VERSION = 1;
  const EXPORT_FORMAT = "pisu44-admin";
  const EXPORT_VERSION = 1;
  const PBKDF2_ITERATIONS = 120000;
  const SESSION_KEY = "pisu44-admin-session";

  const GROUPES = [
    "Adulte et enfant ≥ 15 ans",
    "Enfant < 15 ans",
    "Soutien sanitaire opérationnel",
    "Actes de télémédecine",
    "Généralités et annexes"
  ];

  const TYPES_NOEUDS = [
    ["titre", "Départ"],
    ["action", "Action"],
    ["question", "Décision oui/non"],
    ["widget", "Widget / info-bulle"],
    ["appel", "Appel 15"],
    ["medicament", "Lien fiche médicament"],
    ["fin", "Fin"],
    ["orientation", "Orientation"],
    ["renvoi", "Renvoi"]
  ];

  const PALETTES = [
    { id: "defaut", lab: "Défaut du type", fill: "", stroke: "", color: "" },
    { id: "rouge", lab: "Rouge départ", fill: "#b71c1c", stroke: "#7f0000", color: "#ffffff" },
    { id: "ambre", lab: "Ambre action", fill: "#fff3cd", stroke: "#d6a400", color: "#4a3500" },
    { id: "vert", lab: "Vert médicament", fill: "#e8f5e9", stroke: "#2e7d32", color: "#143d18" },
    { id: "violet", lab: "Violet décision", fill: "#f3e8ff", stroke: "#5b3c88", color: "#2d1948" },
    { id: "bleu", lab: "Bleu appel 15", fill: "#e8f0fb", stroke: "#1f5f99", color: "#103354" },
    { id: "sarcelle", lab: "Sarcelle widget", fill: "#e0f2f1", stroke: "#00796b", color: "#003d36" },
    { id: "gris", lab: "Gris fin", fill: "#eceff1", stroke: "#5f6670", color: "#1f2328" }
  ];

  const ICONES_PISU = [
    ["images/icones/actes-secouristes.png", "Actes secouristes"],
    ["images/icones/inclusion.png", "Inclusion"],
    ["images/icones/exclusion.png", "Exclusion"],
    ["images/icones/bilan.png", "Bilan"],
    ["images/icones/modalite.png", "Modalités"]
  ];

  const clone = x => {
    if (x === undefined) return undefined;
    if (typeof structuredClone === "function") {
      try { return structuredClone(x); } catch (_) {}
    }
    return JSON.parse(JSON.stringify(x));
  };

  const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const el = (tag, attrs = {}, html) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v !== null && v !== undefined) n.setAttribute(k, String(v));
    }
    if (html !== undefined) n.innerHTML = html;
    return n;
  };

  // Copie immuable des originaux du carnet au chargement : aucun original n'est jamais écrasé.
  const ORIG_PAGES = clone(window.PISU_PAGES || {});
  const localRecords = new Map();
  let authRecord = null;
  let unlocked = false;
  let dbInstance = null;
  let appHooks = null;

  // ------------------------------------------------------------- Sécurité : hachage salé PBKDF2-SHA-256 & SHA-256 canonique
  const hexOf = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, "0")).join("");
  const bytesFromHex = hex => {
    const clean = String(hex || "").replace(/[^0-9a-f]/gi, "");
    const out = new Uint8Array(clean.length / 2);
    for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
    return out;
  };

  async function sha256Hex(str) {
    const data = new TextEncoder().encode(String(str));
    const digest = await crypto.subtle.digest("SHA-256", data);
    return hexOf(digest);
  }

  async function deriveCodeHash(code, saltHex, iterations = PBKDF2_ITERATIONS) {
    const enc = new TextEncoder();
    const keyMat = await crypto.subtle.importKey("raw", enc.encode(String(code)), "PBKDF2", false, ["deriveBits"]);
    const bits = await crypto.subtle.deriveBits(
      { name: "PBKDF2", salt: bytesFromHex(saltHex), iterations, hash: "SHA-256" },
      keyMat,
      256
    );
    return hexOf(bits);
  }

  function timingSafeEqualHex(a, b) {
    const ba = bytesFromHex(a), bb = bytesFromHex(b);
    if (!ba.length || ba.length !== bb.length) return false;
    let diff = 0;
    for (let i = 0; i < ba.length; i++) diff |= ba[i] ^ bb[i];
    return diff === 0;
  }

  function canonicalize(val) {
    if (val === null || typeof val !== "object") return JSON.stringify(val);
    if (Array.isArray(val)) return "[" + val.map(canonicalize).join(",") + "]";
    const keys = Object.keys(val).filter(k => val[k] !== undefined).sort();
    return "{" + keys.map(k => JSON.stringify(k) + ":" + canonicalize(val[k])).join(",") + "}";
  }

  // ------------------------------------------------------------- Assainissement HTML, images et logigrammes
  const SAFE_TAGS = new Set([
    "H2", "H3", "H4", "P", "UL", "OL", "LI", "TABLE", "THEAD", "TBODY", "TR", "TH", "TD",
    "B", "STRONG", "I", "EM", "U", "SUP", "SUB", "BR", "DIV", "SPAN", "FIGURE", "FIGCAPTION", "IMG", "SMALL"
  ]);
  const DROP_TAGS = new Set([
    "SCRIPT", "STYLE", "IFRAME", "OBJECT", "EMBED", "SVG", "MATH", "FORM", "INPUT",
    "BUTTON", "TEXTAREA", "SELECT", "LINK", "META", "BASE", "AUDIO", "VIDEO", "SOURCE"
  ]);

  function isSafeImageSrc(src) {
    const s = String(src || "").trim();
    if (!s) return false;
    if (/^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(s)) {
      return s.length <= 2800000;
    }
    if (s.includes("..") || s.includes(":") || s.startsWith("/")) return false;
    return /^(images|icones|techniques|trauma|preparations|carnet)\/[A-Za-z0-9._/-]+\.(png|jpg|jpeg|webp|gif|svg)$/i.test(s);
  }

  function sanitizeHtml(dirty) {
    const raw = String(dirty || "");
    if (!raw.trim()) return "";
    const doc = new DOMParser().parseFromString(raw, "text/html");
    function cleanNode(node) {
      for (const child of [...node.childNodes]) {
        if (child.nodeType === Node.COMMENT_NODE) {
          child.remove();
          continue;
        }
        if (child.nodeType !== Node.ELEMENT_NODE) continue;
        const tag = child.tagName.toUpperCase();
        if (DROP_TAGS.has(tag)) {
          child.remove();
          continue;
        }
        if (!SAFE_TAGS.has(tag)) {
          cleanNode(child);
          child.replaceWith(...child.childNodes);
          continue;
        }
        for (const attr of [...child.attributes]) {
          const name = attr.name.toLowerCase();
          const val = attr.value;
          if (name.startsWith("on") || name === "style" || name === "id" || name === "srcdoc") {
            child.removeAttribute(attr.name);
          } else if (name === "class") {
            const safeCls = val.split(/\s+/).filter(c => /^[a-zA-Z0-9_-]{1,32}$/.test(c) && !/^adm-|^ac-/.test(c)).join(" ");
            if (safeCls) child.setAttribute("class", safeCls);
            else child.removeAttribute("class");
          } else if ((tag === "TD" || tag === "TH") && (name === "colspan" || name === "rowspan")) {
            const n = Math.max(1, Math.min(20, parseInt(val, 10) || 1));
            child.setAttribute(name, String(n));
          } else if (tag === "SUP" && name === "data-m" && /^M\d{1,2}$/.test(val)) {
            child.setAttribute("data-m", val);
          } else if (tag === "IMG" && name === "src") {
            if (!isSafeImageSrc(val)) {
              child.remove();
              break;
            }
          } else if (tag === "IMG" && name === "alt") {
            child.setAttribute("alt", val.slice(0, 240));
          } else if (tag === "IMG" && (name === "width" || name === "height")) {
            const n = parseInt(val, 10);
            if (n > 0 && n <= 2400) child.setAttribute(name, String(n));
            else child.removeAttribute(name);
          } else if (tag === "IMG" && name === "loading" && (val === "lazy" || val === "eager")) {
            child.setAttribute("loading", val);
          } else {
            child.removeAttribute(attr.name);
          }
        }
        if (child.parentNode) {
          if (tag === "IMG" && !child.getAttribute("src")) child.remove();
          else cleanNode(child);
        }
      }
    }
    cleanNode(doc.body);
    return doc.body.innerHTML.trim();
  }

  function validCode(code) {
    const c = String(code || "").trim();
    if (!c || c === "__proto__" || c === "constructor" || c === "prototype") return false;
    return /^[A-Z0-9][A-Z0-9-]{0,19}$/.test(c);
  }

  function validHexColor(c) {
    return typeof c === "string" && /^#[0-9a-fA-F]{6}$/.test(c) ? c.toLowerCase() : "";
  }

  function nodeHtmlFromTxt(txt, meds = []) {
    const lines = String(txt || "").split(/\r?\n/);
    const medSet = new Set((meds || []).filter(m => /^M\d{1,2}$/.test(m)));
    return lines.map(line => {
      let s = esc(line);
      medSet.forEach(m => {
        s = s.replace(new RegExp(`\\b${m}\\b`, "g"), `<sup class="m" data-m="${m}">${m}</sup>`);
      });
      return `<div>${s || "&nbsp;"}</div>`;
    }).join("");
  }

  function sanitizeLogi(rawLogi) {
    if (!rawLogi || typeof rawLogi !== "object") return null;
    const rawNodes = Array.isArray(rawLogi.nodes) ? rawLogi.nodes : [];
    if (!rawNodes.length) return null;
    const allowedKinds = new Set(TYPES_NOEUDS.map(([k]) => k));
    const seenIds = new Set();
    const nodes = [];
    for (let i = 0; i < rawNodes.length && nodes.length < 150; i++) {
      const r = rawNodes[i] || {};
      let id = String(r.id || `n${i + 1}`).replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 32) || `n${i + 1}`;
      while (seenIds.has(id)) id = id + "_" + (i + 1);
      seenIds.add(id);
      const k = allowedKinds.has(r.k) ? r.k : "action";
      const txt = String(r.txt ?? "").slice(0, 1200);
      const meds = [...new Set((Array.isArray(r.meds) ? r.meds : []).filter(m => typeof m === "string" && /^M\d{1,2}$/.test(m)))];
      const liens = (Array.isArray(r.liens) ? r.liens : [])
        .filter(l => l && typeof l.href === "string" && /^#\/(med|p|t)\/[A-Za-z0-9_-]{1,32}$/.test(l.href))
        .slice(0, 10)
        .map(l => ({ href: l.href, lab: String(l.lab || l.href).slice(0, 80) }));
      const html = r.html ? sanitizeHtml(r.html) : nodeHtmlFromTxt(txt, meds);
      nodes.push({
        id,
        k,
        txt,
        html: html || nodeHtmlFromTxt(txt, meds),
        x: Number.isFinite(+r.x) ? Math.round(+r.x) : 160,
        y: Number.isFinite(+r.y) ? Math.round(+r.y) : i * 120 + 20,
        w: Number.isFinite(+r.w) ? Math.max(100, Math.min(600, Math.round(+r.w))) : 240,
        h: Number.isFinite(+r.h) ? Math.max(48, Math.min(400, Math.round(+r.h))) : 80,
        meds,
        liens,
        infoTitre: String(r.infoTitre || "").slice(0, 80),
        info: sanitizeHtml(r.info || ""),
        customFill: validHexColor(r.customFill),
        customStroke: validHexColor(r.customStroke),
        customColor: validHexColor(r.customColor),
        fill: r.fill || null,
        stroke: r.stroke || null,
        color: r.color || null
      });
    }
    const validIds = new Set(nodes.map(n => n.id));
    const rawEdges = Array.isArray(rawLogi.edges) ? rawLogi.edges : [];
    const edges = [];
    const seenEdges = new Set();
    for (let i = 0; i < rawEdges.length && edges.length < 300; i++) {
      const e = rawEdges[i] || {};
      const s = String(e.s || ""), t = String(e.t || "");
      if (!validIds.has(s) || !validIds.has(t) || s === t) continue;
      const label = String(e.label || "").trim().slice(0, 60);
      const sig = `${s}->${t}:${label}`;
      if (seenEdges.has(sig)) continue;
      seenEdges.add(sig);
      edges.push({
        id: String(e.id || `e${edges.length + 1}`).replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 32) || `e${edges.length + 1}`,
        s,
        t,
        label,
        arrow: true
      });
    }
    const start = validIds.has(rawLogi.start) ? rawLogi.start : nodes[0].id;
    const notes = (Array.isArray(rawLogi.notes) ? rawLogi.notes : []).filter(id => validIds.has(id));
    return { box: [0, 0, 760, Math.max(600, nodes.length * 130)], start, nodes, edges, notes, icons: [] };
  }

  function sanitizePage(rawPage, fallbackCode) {
    const code = String(rawPage?.code || fallbackCode || "").trim();
    if (!validCode(code)) throw new Error("Code de protocole invalide (lettres majuscules, chiffres et tirets uniquement).");
    const titre = String(rawPage?.titre || "").trim().slice(0, 240);
    if (!titre) throw new Error("Le titre du protocole est obligatoire.");
    const groupe = GROUPES.includes(rawPage?.groupe) ? rawPage.groupe : GROUPES[0];
    const fiche = sanitizeHtml(rawPage?.fiche || "");
    const protocole = sanitizeHtml(rawPage?.protocole || "");
    const logi = rawPage?.logi ? sanitizeLogi(rawPage.logi) : null;
    const medsSet = new Set(Array.isArray(rawPage?.meds) ? rawPage.meds.filter(m => /^M\d{1,2}$/.test(m)) : []);
    if (logi) logi.nodes.forEach(n => (n.meds || []).forEach(m => medsSet.add(m)));
    return {
      code,
      titre,
      groupe,
      fiche,
      protocole,
      logi,
      meds: [...medsSet]
    };
  }

  async function processSafeImageFile(file) {
    if (!file || typeof file.size !== "number") throw new Error("Aucun fichier sélectionné.");
    if (file.size > 8 * 1024 * 1024) throw new Error("Image trop volumineuse (maximum 8 Mo).");
    if (!["image/png", "image/jpeg", "image/webp", "image/gif"].includes(file.type)) {
      throw new Error("Format refusé : seuls PNG, JPEG, WebP et GIF sont acceptés (SVG refusé par sécurité).");
    }
    const blobUrl = URL.createObjectURL(file);
    try {
      const img = await new Promise((resolve, reject) => {
        const i = new Image();
        i.onload = () => resolve(i);
        i.onerror = () => reject(new Error("Fichier image illisible ou corrompu."));
        i.src = blobUrl;
      });
      if (!img.naturalWidth || !img.naturalHeight) throw new Error("Dimensions d'image invalides.");
      const maxDim = 960;
      const ratio = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight));
      const w = Math.max(1, Math.round(img.naturalWidth * ratio));
      const h = Math.max(1, Math.round(img.naturalHeight * ratio));
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");
      if (file.type === "image/jpeg") {
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, w, h);
      }
      ctx.drawImage(img, 0, 0, w, h);
      // Le ré-encodage par canvas élimine les métadonnées EXIF/GPS personnelles et tout contenu actif.
      const outMime = file.type === "image/png" && w * h <= 360000 ? "image/png" : "image/jpeg";
      const dataUrl = canvas.toDataURL(outMime, 0.85);
      if (!isSafeImageSrc(dataUrl)) throw new Error("Image ré-encodée trop lourde pour le stockage hors ligne.");
      return { dataUrl, width: w, height: h };
    } finally {
      URL.revokeObjectURL(blobUrl);
    }
  }

  // ------------------------------------------------------------- Couche IndexedDB hors ligne
  function openDb() {
    if (dbInstance) return Promise.resolve(dbInstance);
    return new Promise((resolve, reject) => {
      if (!("indexedDB" in window)) {
        reject(new Error("IndexedDB indisponible dans ce navigateur."));
        return;
      }
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains("meta")) db.createObjectStore("meta", { keyPath: "key" });
        if (!db.objectStoreNames.contains("protocols")) db.createObjectStore("protocols", { keyPath: "code" });
        if (!db.objectStoreNames.contains("history")) {
          const hs = db.createObjectStore("history", { keyPath: "id", autoIncrement: true });
          hs.createIndex("by_code", "code", { unique: false });
        }
      };
      req.onsuccess = () => { dbInstance = req.result; resolve(dbInstance); };
      req.onerror = () => reject(req.error || new Error("Ouverture IndexedDB refusée."));
    });
  }

  function idbTx(stores, mode, fn) {
    return openDb().then(db => new Promise((resolve, reject) => {
      const tx = db.transaction(stores, mode);
      let res;
      try { res = fn(tx); } catch (err) { reject(err); return; }
      tx.oncomplete = () => resolve(res && res.result !== undefined ? res.result : res);
      tx.onerror = () => reject(tx.error || new Error("Erreur de transaction IndexedDB."));
      tx.onabort = () => reject(tx.error || new Error("Transaction IndexedDB annulée."));
    }));
  }

  function idbGetAll(storeName) {
    return openDb().then(db => new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, "readonly");
      const req = tx.objectStore(storeName).getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    }));
  }

  function idbGetHistoryForCode(code) {
    return openDb().then(db => new Promise((resolve, reject) => {
      const tx = db.transaction("history", "readonly");
      const idx = tx.objectStore("history").index("by_code");
      const req = idx.getAll(code);
      req.onsuccess = () => resolve((req.result || []).sort((a, b) => b.ts - a.ts || b.id - a.id));
      req.onerror = () => reject(req.error);
    }));
  }

  function applyRuntimePages() {
    const P = window.PISU_PAGES;
    if (!P) return;
    // Remet d'abord toutes les pages d'origine, retire les créations supprimées, puis applique la couche locale.
    for (const k of Object.keys(P)) {
      if (!(k in ORIG_PAGES) && !localRecords.has(k)) delete P[k];
    }
    for (const [k, orig] of Object.entries(ORIG_PAGES)) {
      if (!localRecords.has(k)) P[k] = clone(orig);
    }
    for (const [k, rec] of localRecords.entries()) {
      P[k] = clone(rec.page);
    }
    syncMedicationBacklinks();
    syncTopAdminBar();
  }

  function syncMedicationBacklinks() {
    const M = window.PISU_MEDS || {};
    const P = window.PISU_PAGES || {};
    for (const [mCode, med] of Object.entries(M)) {
      if (!med._origProtos) med._origProtos = [...(med.protos || [])];
      const set = new Set(med._origProtos.filter(c => P[c]));
      for (const [pCode, page] of Object.entries(P)) {
        const meds = new Set(page.meds || []);
        (page.logi?.nodes || []).forEach(n => (n.meds || []).forEach(x => meds.add(x)));
        if (meds.has(mCode)) set.add(pCode);
        else if (localRecords.has(pCode)) set.delete(pCode);
      }
      med.protos = [...set];
    }
  }

  function invalidateAppCaches() {
    applyRuntimePages();
    if (appHooks?.invalidate) appHooks.invalidate();
  }

  function notifyChanged() {
    applyRuntimePages();
    if (appHooks?.reroute) appHooks.reroute();
  }

  const ready = (async () => {
    try {
      const [metas, protos] = await Promise.all([idbGetAll("meta"), idbGetAll("protocols")]);
      authRecord = metas.find(m => m.key === "auth") || null;
      for (const rec of protos) {
        if (rec && validCode(rec.code) && rec.page) {
          try {
            const clean = sanitizePage(rec.page, rec.code);
            localRecords.set(rec.code, {
              code: rec.code,
              created: !ORIG_PAGES[rec.code],
              page: clean,
              updatedAt: rec.updatedAt || new Date().toISOString()
            });
          } catch (_) {}
        }
      }
      if (authRecord?.hashHex) {
        try {
          if (sessionStorage.getItem(SESSION_KEY) === authRecord.hashHex.slice(0, 24)) unlocked = true;
        } catch (_) {}
      }
      applyRuntimePages();
      if (localRecords.size || /^#\/admin(\/|$)/.test(location.hash) || unlocked) {
        if (appHooks?.reroute) appHooks.reroute();
      }
    } catch (_) {}
  })();

  // ------------------------------------------------------------- Opérations métier : auth, sauvegarde, historique, retour original, export/import
  async function setAdminCode(newCode, currentCode = null) {
    const c = String(newCode || "");
    if (c.length < 4) throw new Error("Choisir un code local d'au moins 4 caractères.");
    if (authRecord) {
      const ok = await verifyAdminCode(currentCode);
      if (!ok) throw new Error("Code actuel incorrect.");
    }
    const saltBytes = new Uint8Array(16);
    crypto.getRandomValues(saltBytes);
    const saltHex = hexOf(saltBytes);
    const hashHex = await deriveCodeHash(c, saltHex, PBKDF2_ITERATIONS);
    const rec = {
      key: "auth",
      algo: "PBKDF2-SHA256",
      iterations: PBKDF2_ITERATIONS,
      saltHex,
      hashHex,
      updatedAt: new Date().toISOString()
    };
    await idbTx(["meta"], "readwrite", tx => tx.objectStore("meta").put(rec));
    authRecord = rec;
    unlocked = true;
    try { sessionStorage.setItem(SESSION_KEY, rec.hashHex.slice(0, 24)); } catch (_) {}
    syncTopAdminBar();
  }

  let failedAttempts = 0;
  let lockUntil = 0;
  async function verifyAdminCode(code) {
    if (!authRecord) return false;
    if (Date.now() < lockUntil) {
      const sec = Math.ceil((lockUntil - Date.now()) / 1000);
      throw new Error(`Trop d'essais : patienter ${sec} s.`);
    }
    const candidate = await deriveCodeHash(String(code || ""), authRecord.saltHex, authRecord.iterations || PBKDF2_ITERATIONS);
    const ok = timingSafeEqualHex(candidate, authRecord.hashHex);
    if (!ok) {
      failedAttempts++;
      if (failedAttempts >= 4) lockUntil = Date.now() + Math.min(30000, failedAttempts * 2000);
      return false;
    }
    failedAttempts = 0;
    unlocked = true;
    try { sessionStorage.setItem(SESSION_KEY, authRecord.hashHex.slice(0, 24)); } catch (_) {}
    syncTopAdminBar();
    return true;
  }

  function lockAdmin() {
    unlocked = false;
    try { sessionStorage.removeItem(SESSION_KEY); } catch (_) {}
    syncTopAdminBar();
  }

  async function saveProtocol(rawPage, action = "modification", summary = "") {
    if (!unlocked) throw new Error("Déverrouiller le mode admin avant d'enregistrer.");
    const page = sanitizePage(rawPage, rawPage?.code);
    const created = !ORIG_PAGES[page.code];
    const now = new Date().toISOString();
    const record = { code: page.code, created, page, updatedAt: now };
    const histEntry = {
      code: page.code,
      ts: Date.now(),
      action,
      summary: summary || (action === "creation" ? "Création du protocole" : "Enregistrement local"),
      created,
      snapshot: clone(page)
    };
    await idbTx(["protocols", "history"], "readwrite", tx => {
      tx.objectStore("protocols").put(record);
      tx.objectStore("history").add(histEntry);
    });
    await trimHistory(page.code, 30);
    localRecords.set(page.code, record);
    applyRuntimePages();
    return record;
  }

  async function trimHistory(code, maxEntries = 30) {
    const entries = await idbGetHistoryForCode(code);
    if (entries.length <= maxEntries) return;
    const toDelete = entries.slice(maxEntries);
    await idbTx(["history"], "readwrite", tx => {
      const st = tx.objectStore("history");
      toDelete.forEach(e => st.delete(e.id));
    });
  }

  async function revertToOriginal(code) {
    if (!unlocked) throw new Error("Déverrouiller le mode admin avant de rétablir l'original.");
    if (!ORIG_PAGES[code]) throw new Error("Ce protocole a été créé localement et n'a pas d'original SDIS.");
    const prev = localRecords.get(code)?.page || null;
    await idbTx(["protocols", "history"], "readwrite", tx => {
      tx.objectStore("protocols").delete(code);
      tx.objectStore("history").add({
        code,
        ts: Date.now(),
        action: "retour-original",
        summary: "Retour à l'original SDIS (surcharge locale retirée)",
        created: false,
        snapshot: prev ? clone(prev) : null,
        revertedToOriginal: true
      });
    });
    localRecords.delete(code);
    notifyChanged();
  }

  async function deleteCreatedProtocol(code) {
    if (!unlocked) throw new Error("Déverrouiller le mode admin avant de supprimer.");
    if (ORIG_PAGES[code]) throw new Error("Les protocoles originaux du SDIS ne peuvent pas être supprimés.");
    const prev = localRecords.get(code)?.page || null;
    await idbTx(["protocols", "history"], "readwrite", tx => {
      tx.objectStore("protocols").delete(code);
      if (prev) {
        tx.objectStore("history").add({
          code,
          ts: Date.now(),
          action: "suppression",
          summary: "Suppression du protocole local",
          created: true,
          snapshot: clone(prev)
        });
      }
    });
    localRecords.delete(code);
    notifyChanged();
  }

  async function restoreHistoryEntry(entry) {
    if (!unlocked) throw new Error("Déverrouiller le mode admin avant de restaurer.");
    if (!entry || !entry.snapshot) throw new Error("Cette entrée ne contient pas d'instantané restaurable.");
    const dateStr = new Date(entry.ts).toLocaleString("fr-FR");
    await saveProtocol(entry.snapshot, "restauration", `Restauration de la version du ${dateStr}`);
    notifyChanged();
  }

  async function buildExportObject(onlyCode = null) {
    const protocols = {};
    for (const [code, rec] of [...localRecords.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      if (onlyCode && code !== onlyCode) continue;
      protocols[code] = {
        code: rec.code,
        created: rec.created,
        updatedAt: rec.updatedAt,
        page: rec.page
      };
    }
    const allHist = await idbGetAll("history");
    const history = allHist
      .filter(h => !onlyCode || h.code === onlyCode)
      .sort((a, b) => a.ts - b.ts)
      .slice(-200)
      .map(h => ({
        code: h.code,
        ts: h.ts,
        action: h.action,
        summary: h.summary,
        created: !!h.created,
        snapshot: h.snapshot || null
      }));
    const core = {
      format: EXPORT_FORMAT,
      version: EXPORT_VERSION,
      protocols,
      history
    };
    const integrity = "sha256:" + await sha256Hex(canonicalize(core));
    return {
      format: EXPORT_FORMAT,
      version: EXPORT_VERSION,
      exportedAt: new Date().toISOString(),
      integrity,
      protocols,
      history
    };
  }

  async function importJsonString(jsonText) {
    if (!unlocked) throw new Error("Déverrouiller le mode admin avant d'importer.");
    const raw = String(jsonText || "").trim();
    if (!raw) throw new Error("Contenu JSON vide.");
    if (raw.length > 15 * 1024 * 1024) throw new Error("Fichier d'import trop volumineux (max 15 Mo).");
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (_) {
      throw new Error("JSON invalide : impossible de lire le fichier.");
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("Structure d'import invalide.");
    }
    if (parsed.format !== EXPORT_FORMAT) {
      throw new Error(`Format non reconnu (attendu : « ${EXPORT_FORMAT} »).`);
    }
    if (parsed.version !== EXPORT_VERSION) {
      throw new Error(`Version de schéma non prise en charge (${esc(parsed.version)}).`);
    }
    if (typeof parsed.integrity !== "string" || !parsed.integrity.startsWith("sha256:")) {
      throw new Error("Empreinte d'intégrité SHA-256 absente.");
    }
    if (!parsed.protocols || typeof parsed.protocols !== "object" || Array.isArray(parsed.protocols)) {
      throw new Error("Section « protocols » absente ou invalide.");
    }
    const expectedCore = {
      format: parsed.format,
      version: parsed.version,
      protocols: parsed.protocols,
      history: Array.isArray(parsed.history) ? parsed.history : []
    };
    const computed = "sha256:" + await sha256Hex(canonicalize(expectedCore));
    if (computed !== parsed.integrity) {
      throw new Error("Empreinte SHA-256 invalide : le fichier a été modifié ou tronqué.");
    }

    const toSave = [];
    for (const [k, item] of Object.entries(parsed.protocols)) {
      if (k === "__proto__" || k === "constructor" || k === "prototype") continue;
      const code = item?.code || k;
      const cleanPage = sanitizePage(item?.page || item, code);
      toSave.push({
        code: cleanPage.code,
        created: !ORIG_PAGES[cleanPage.code],
        page: cleanPage,
        updatedAt: typeof item?.updatedAt === "string" ? item.updatedAt : new Date().toISOString()
      });
    }
    if (!toSave.length) throw new Error("Aucun protocole valide trouvé dans l'import.");

    await idbTx(["protocols", "history"], "readwrite", tx => {
      const ps = tx.objectStore("protocols");
      const hs = tx.objectStore("history");
      for (const rec of toSave) {
        ps.put(rec);
        hs.add({
          code: rec.code,
          ts: Date.now(),
          action: "import",
          summary: "Import JSON vérifié (SHA-256)",
          created: rec.created,
          snapshot: clone(rec.page)
        });
      }
    });
    for (const rec of toSave) localRecords.set(rec.code, rec);
    invalidateAppCaches();
    return toSave.map(r => r.code);
  }

  // ------------------------------------------------------------- Modèles de création (vide, modèle PISU, copie)
  function buildNewProtocolTemplate(mode, code, titre, groupe, copyFromCode) {
    if (mode === "copie") {
      const src = (window.PISU_PAGES || {})[copyFromCode];
      if (!src) throw new Error("Protocole source introuvable pour la copie.");
      const copied = clone(src);
      copied.code = code;
      copied.titre = titre;
      copied.groupe = groupe;
      if (copied.logi?.nodes?.length) {
        const st = copied.logi.nodes.find(n => n.id === copied.logi.start) || copied.logi.nodes[0];
        if (st && st.k === "titre") {
          st.txt = titre;
          st.html = nodeHtmlFromTxt(titre, st.meds);
        }
      }
      return sanitizePage(copied, code);
    }
    if (mode === "modele") {
      const fiche = [
        `<h3><img src="images/icones/actes-secouristes.png" alt="" width="42" height="45"> <strong>ACTES SECOURISTES</strong></h3>`,
        `<p class="callout warning">Position adaptée et sécurité de l'intervention</p>`,
        `<h3><img src="images/icones/inclusion.png" alt="" width="44" height="45"> <strong>CRITÈRES D'INCLUSION</strong></h3>`,
        `<p class="callout success">Critère clinique principal d'inclusion</p>`,
        `<h3><img src="images/icones/exclusion.png" alt="" width="41" height="45"> <strong>CRITÈRES D'EXCLUSION</strong></h3>`,
        `<p class="callout danger">Contre-indication ou critère d'exclusion</p>`,
        `<h3><img src="images/icones/bilan.png" alt="" width="41" height="44"> <strong>BILAN PARAMÉDICAL</strong></h3>`,
        `<p class="callout info">Constantes complètes : conscience, FR, SpO2, FC, PA, T°, glycémie</p>`,
        `<h3><img src="images/icones/modalite.png" alt="" width="41" height="42"> <strong>MODALITÉS PRATIQUES</strong></h3>`,
        `<p class="callout">Surveillance rapprochée jusqu'à la médicalisation ou l'arrivée à l'hôpital.</p>`
      ].join("\n");
      const protocole = [
        `<h3><strong>1. Bilan paramédical</strong></h3>`,
        `<ul><li>Recueillir les antécédents, traitements habituels et allergies.</li><li>Évaluer les paramètres vitaux complets.</li></ul>`,
        `<h3><strong>2. Conduite à tenir</strong></h3>`,
        `<p>Appliquer les étapes du logigramme et transmettre un bilan structuré au CRRA 15.</p>`,
        `<h3><strong>3. Surveillance</strong></h3>`,
        `<p>Réévaluer régulièrement l'efficacité et tracer les actions au journal.</p>`
      ].join("\n");
      const logi = {
        start: "depart",
        nodes: [
          { id: "depart", k: "titre", txt: titre, x: 180, y: 20, w: 240, h: 72, meds: [] },
          { id: "act1", k: "action", txt: "Évaluation initiale et mise en condition", x: 180, y: 130, w: 240, h: 76, meds: [] },
          { id: "dec1", k: "question", txt: "Signe de gravité immédiat ?", x: 180, y: 245, w: 240, h: 80, meds: [] },
          { id: "app15", k: "appel", txt: "15", x: 50, y: 375, w: 210, h: 64, meds: [] },
          { id: "surv", k: "widget", txt: "Surveillance et réévaluation", infoTitre: "Points de vigilance", info: "<p>Contrôler FR, SpO2, FC et PA toutes les 5 minutes.</p>", x: 310, y: 375, w: 220, h: 76, meds: [] },
          { id: "fin", k: "fin", txt: "Orientation selon avis du médecin régulateur", x: 180, y: 500, w: 240, h: 72, meds: [] }
        ],
        edges: [
          { id: "e1", s: "depart", t: "act1", label: "" },
          { id: "e2", s: "act1", t: "dec1", label: "" },
          { id: "e3", s: "dec1", t: "app15", label: "OUI" },
          { id: "e4", s: "dec1", t: "surv", label: "NON" },
          { id: "e5", s: "app15", t: "fin", label: "" },
          { id: "e6", s: "surv", t: "fin", label: "" }
        ],
        notes: []
      };
      return sanitizePage({ code, titre, groupe, fiche, protocole, logi, meds: [] }, code);
    }
    // Gabarit vide
    const logi = {
      start: "depart",
      nodes: [
        { id: "depart", k: "titre", txt: titre, x: 180, y: 24, w: 240, h: 72, meds: [] }
      ],
      edges: [],
      notes: []
    };
    return sanitizePage({
      code,
      titre,
      groupe,
      fiche: `<p>Fiche locale à compléter.</p>`,
      protocole: `<p>Protocole détaillé à compléter.</p>`,
      logi,
      meds: []
    }, code);
  }

  // ------------------------------------------------------------- Composants UI : Barre Admin, Bandeau non validé, Accès masqué
  let topBarEl = null;
  function syncTopAdminBar() {
    if (!document.body) return;
    if (!unlocked) {
      if (topBarEl) { topBarEl.remove(); topBarEl = null; }
      return;
    }
    if (!topBarEl) {
      topBarEl = el("div", { class: "adm-barre", role: "region", "aria-label": "Mode admin local" });
      const bInt = document.querySelector(".b-int");
      const header = document.querySelector("header.barre");
      if (bInt) bInt.after(topBarEl);
      else if (header) header.after(topBarEl);
      else document.body.prepend(topBarEl);
    }
    const hash = decodeURIComponent(location.hash || "");
    const mProto = hash.match(/^#\/p\/([^/]+)/);
    const codeProto = mProto && window.PISU_PAGES?.[mProto[1]] ? mProto[1] : null;
    topBarEl.innerHTML = "";
    topBarEl.appendChild(el("span", { class: "adm-barre-etat" }, `⚙ Mode admin actif <small>(local, hors ligne)</small>`));
    if (codeProto) {
      topBarEl.appendChild(el("a", { class: "b adm-btn-prim", href: `#/admin/editer/${encodeURIComponent(codeProto)}` }, `Éditer ${esc(codeProto)}`));
    }
    topBarEl.appendChild(el("a", { class: "b", href: "#/admin/nouveau" }, "+ Protocole"));
    topBarEl.appendChild(el("a", { class: "b", href: "#/admin" }, `Gérer (${localRecords.size})`));
    const btnLock = el("button", { type: "button", class: "b" }, "Verrouiller");
    btnLock.onclick = () => {
      lockAdmin();
      if (/^#\/admin(\/|$)/.test(location.hash)) location.hash = "#/";
      else if (appHooks?.reroute) appHooks.reroute();
      appHooks?.toast?.("Mode admin verrouillé");
    };
    topBarEl.appendChild(btnLock);
  }

  function renderNotice(code) {
    if (!localRecords.has(code)) return null;
    const rec = localRecords.get(code);
    const hasOrig = !!ORIG_PAGES[code];
    const box = el("div", { class: "non-valide-bandeau", role: "alert" });
    box.innerHTML = `<strong>Modifié, non validé SDIS</strong>`
      + `<p>${rec.created ? "Protocole créé localement" : "Protocole localement modifié"} sur cet appareil, non validé par le SSSM / SDIS 44. `
      + `<b>Les calculs automatiques de doses et de volumes sont désactivés</b> sur cette page pour éviter toute confusion clinique.</p>`;
    if (unlocked) {
      const act = el("div", { class: "non-valide-actions" });
      act.appendChild(el("a", { class: "b adm-prim", href: `#/admin/editer/${encodeURIComponent(code)}` }, "Éditer la page"));
      act.appendChild(el("a", { class: "b", href: `#/admin/historique/${encodeURIComponent(code)}` }, "Historique"));
      if (hasOrig) {
        const rev = el("button", { type: "button", class: "b adm-dan" }, "Retour à l'original SDIS");
        rev.onclick = async () => {
          if (!rev.dataset.confirm) {
            rev.dataset.confirm = "1";
            rev.textContent = "Confirmer le retour à l'original SDIS ?";
            setTimeout(() => { if (rev.isConnected) { delete rev.dataset.confirm; rev.textContent = "Retour à l'original SDIS"; } }, 4000);
            return;
          }
          await revertToOriginal(code);
          appHooks?.toast?.(`${code} rétabli à l'original SDIS`);
        };
        act.appendChild(rev);
      }
      box.appendChild(act);
    }
    return box;
  }

  function attachHiddenPlusTrigger(container, aproposEl) {
    if (!container) return;
    const sec = el("section", { class: "bloc adm-secret-menu", hidden: unlocked ? null : "" });
    const renderSec = () => {
      sec.innerHTML = `<h2>Administration locale</h2>`
        + `<p class="petit">Édition hors ligne des protocoles et logigrammes sur cet appareil. Verrou local par empreinte salée (pas d'authentification serveur).</p>`
        + `<a class="ligne" href="#/admin"><span class="code">${unlocked ? "ACTIF" : "ADMIN"}</span>`
        + `<span>${unlocked ? `Ouvrir le panneau d'édition (${localRecords.size} protocole${localRecords.size > 1 ? "s" : ""} local/locaux)` : "Déverrouiller ou configurer le mode admin"}</span></a>`;
    };
    renderSec();
    const bindFiveTaps = target => {
      if (!target) return;
      target.style.userSelect = "none";
      target.style.webkitUserSelect = "none";
      let taps = 0, lastTap = 0;
      target.addEventListener("click", () => {
        const now = Date.now();
        taps = now - lastTap < 1200 ? taps + 1 : 1;
        lastTap = now;
        if (taps >= 5) {
          sec.hidden = false;
          renderSec();
          sec.scrollIntoView({ behavior: "instant", block: "nearest" });
        }
      });
    };
    bindFiveTaps(container.querySelector(".h-rub"));
    bindFiveTaps(aproposEl);
    container.appendChild(sec);
  }

  // ------------------------------------------------------------- Vues complètes #/admin/*
  const SECURITY_NOTICE_HTML = `<div class="adm-avert"><b>Information sur le verrou local :</b> ce code est choisi localement et <b>seule son empreinte salée</b> (PBKDF2-SHA-256, 120 000 itérations) est stockée dans IndexedDB sur cet appareil. <b>Ce verrou local n'est pas une authentification serveur</b> : aucune donnée ni aucun jeton n'est envoyé sur le réseau ni présent dans le dépôt.</div>`;

  function renderAuthGate(root, onUnlocked) {
    const card = el("section", { class: "adm-carte" });
    if (!authRecord) {
      card.innerHTML = `<h2>Configurer le code admin local</h2>${SECURITY_NOTICE_HTML}`;
      const f1 = el("div", { class: "adm-champ" }, `<label for="adm-c1">Choisir un code local (4 caractères min.)</label><input id="adm-c1" type="password" autocomplete="new-password" placeholder="Code local">`);
      const f2 = el("div", { class: "adm-champ" }, `<label for="adm-c2">Confirmer le code local</label><input id="adm-c2" type="password" autocomplete="new-password" placeholder="Répéter le code">`);
      const msg = el("div", { class: "adm-msg err", hidden: "" });
      const act = el("div", { class: "adm-actions" });
      const btn = el("button", { type: "button", class: "b adm-prim" }, "Enregistrer l'empreinte salée et ouvrir");
      const go = async () => {
        msg.hidden = true;
        const v1 = f1.querySelector("input").value;
        const v2 = f2.querySelector("input").value;
        if (v1 !== v2) {
          msg.textContent = "Les deux saisies du code ne correspondent pas.";
          msg.hidden = false;
          return;
        }
        try {
          await setAdminCode(v1);
          onUnlocked();
        } catch (err) {
          msg.textContent = err.message || String(err);
          msg.hidden = false;
        }
      };
      btn.onclick = go;
      f2.querySelector("input").addEventListener("keydown", e => { if (e.key === "Enter") go(); });
      act.append(btn, el("a", { class: "b", href: "#/" }, "Annuler"));
      card.append(f1, f2, msg, act);
    } else {
      card.innerHTML = `<h2>Déverrouiller le mode admin</h2>${SECURITY_NOTICE_HTML}`;
      const f1 = el("div", { class: "adm-champ" }, `<label for="adm-code">Code admin local</label><input id="adm-code" type="password" autocomplete="current-password" placeholder="Saisir votre code local">`);
      const msg = el("div", { class: "adm-msg err", hidden: "" });
      const act = el("div", { class: "adm-actions" });
      const btn = el("button", { type: "button", class: "b adm-prim" }, "Déverrouiller");
      const go = async () => {
        msg.hidden = true;
        try {
          const ok = await verifyAdminCode(f1.querySelector("input").value);
          if (!ok) {
            msg.textContent = "Code incorrect.";
            msg.hidden = false;
            return;
          }
          onUnlocked();
        } catch (err) {
          msg.textContent = err.message || String(err);
          msg.hidden = false;
        }
      };
      btn.onclick = go;
      f1.querySelector("input").addEventListener("keydown", e => { if (e.key === "Enter") go(); });
      act.append(btn, el("a", { class: "b", href: "#/" }, "Retour"));
      card.append(f1, msg, act);
    }
    root.appendChild(card);
  }

  function renderDashboard(root) {
    const head = el("section", { class: "adm-carte" });
    head.innerHTML = `<h2>Panneau d'édition locale PISU 44</h2>${SECURITY_NOTICE_HTML}`;
    const acts = el("div", { class: "adm-actions" });
    acts.append(
      el("a", { class: "b adm-prim", href: "#/admin/nouveau" }, "+ Créer un protocole"),
      el("a", { class: "b", href: "#/admin/donnees" }, "Exporter / Importer JSON"),
      el("a", { class: "b", href: "#/admin/code" }, "Changer le code local")
    );
    const lockBtn = el("button", { type: "button", class: "b" }, "Verrouiller");
    lockBtn.onclick = () => { lockAdmin(); location.hash = "#/"; };
    acts.appendChild(lockBtn);
    head.appendChild(acts);
    root.appendChild(head);

    // Protocoles modifiés ou créés localement
    const locCard = el("section", { class: "adm-carte" });
    locCard.innerHTML = `<h2>Protocoles locaux ou modifiés (${localRecords.size})</h2>`;
    if (!localRecords.size) {
      locCard.appendChild(el("p", { class: "petit" }, "Aucune modification locale enregistrée : toutes les pages affichent l'original SDIS."));
    } else {
      for (const [code, rec] of [...localRecords.entries()].sort(([a], [b]) => a.localeCompare(b))) {
        const row = el("div", { class: "adm-edge-row" });
        row.innerHTML = `<span style="flex:1 1 200px"><b>${esc(code)}</b> · ${esc(rec.page.titre)} <span class="non-valide-tag">${rec.created ? "créé, non validé SDIS" : "modifié, non validé SDIS"}</span></span>`;
        row.append(
          el("a", { class: "b adm-prim", href: `#/admin/editer/${encodeURIComponent(code)}` }, "Éditer"),
          el("a", { class: "b", href: `#/p/${encodeURIComponent(code)}` }, "Voir"),
          el("a", { class: "b", href: `#/admin/historique/${encodeURIComponent(code)}` }, "Historique")
        );
        if (ORIG_PAGES[code]) {
          const bRev = el("button", { type: "button", class: "b adm-dan" }, "Original SDIS");
          bRev.onclick = async () => {
            if (!bRev.dataset.c) { bRev.dataset.c = "1"; bRev.textContent = "Confirmer ?"; return; }
            await revertToOriginal(code);
            appHooks?.toast?.(`${code} rétabli à l'original`);
          };
          row.appendChild(bRev);
        } else {
          const bDel = el("button", { type: "button", class: "b adm-dan" }, "Supprimer");
          bDel.onclick = async () => {
            if (!bDel.dataset.c) { bDel.dataset.c = "1"; bDel.textContent = "Confirmer ?"; return; }
            await deleteCreatedProtocol(code);
            appHooks?.toast?.(`${code} supprimé`);
          };
          row.appendChild(bDel);
        }
        locCard.appendChild(row);
      }
    }
    root.appendChild(locCard);

    // Choisir n'importe quel protocole du carnet à éditer
    const allCard = el("section", { class: "adm-carte" });
    allCard.innerHTML = `<h2>Éditer une page existante du carnet</h2><p class="petit">L'original reste intact en mémoire et peut être rétabli à tout moment page par page.</p>`;
    const selWrap = el("div", { class: "adm-champ" });
    const sel = el("select", { "aria-label": "Choisir une page à éditer" });
    Object.values(window.PISU_PAGES || {}).forEach(p => {
      const opt = el("option", { value: p.code }, `${p.code} — ${p.titre}${localRecords.has(p.code) ? " (modifié)" : ""}`);
      sel.appendChild(opt);
    });
    selWrap.appendChild(sel);
    const goAct = el("div", { class: "adm-actions" });
    const goBtn = el("button", { type: "button", class: "b adm-prim" }, "Ouvrir dans l'éditeur");
    goBtn.onclick = () => { if (sel.value) location.hash = `#/admin/editer/${encodeURIComponent(sel.value)}`; };
    goAct.appendChild(goBtn);
    allCard.append(selWrap, goAct);
    root.appendChild(allCard);
  }

  function renderChangeCode(root) {
    const card = el("section", { class: "adm-carte" });
    card.innerHTML = `<h2>Modifier le code admin local</h2>${SECURITY_NOTICE_HTML}`;
    const fOld = el("div", { class: "adm-champ" }, `<label for="adm-old">Code actuel</label><input id="adm-old" type="password" autocomplete="current-password">`);
    const fNew = el("div", { class: "adm-champ" }, `<label for="adm-new">Nouveau code (4 caractères min.)</label><input id="adm-new" type="password" autocomplete="new-password">`);
    const fNew2 = el("div", { class: "adm-champ" }, `<label for="adm-new2">Confirmer le nouveau code</label><input id="adm-new2" type="password" autocomplete="new-password">`);
    const msg = el("div", { class: "adm-msg", hidden: "" });
    const acts = el("div", { class: "adm-actions" });
    const save = el("button", { type: "button", class: "b adm-prim" }, "Mettre à jour l'empreinte salée");
    save.onclick = async () => {
      msg.hidden = true;
      const n1 = fNew.querySelector("input").value, n2 = fNew2.querySelector("input").value;
      if (n1 !== n2) {
        msg.className = "adm-msg err";
        msg.textContent = "La confirmation ne correspond pas.";
        msg.hidden = false;
        return;
      }
      try {
        await setAdminCode(n1, fOld.querySelector("input").value);
        msg.className = "adm-msg ok";
        msg.textContent = "Nouvelle empreinte salée enregistrée.";
        msg.hidden = false;
      } catch (err) {
        msg.className = "adm-msg err";
        msg.textContent = err.message || String(err);
        msg.hidden = false;
      }
    };
    acts.append(save, el("a", { class: "b", href: "#/admin" }, "← Retour à le panneau"));
    card.append(fOld, fNew, fNew2, msg, acts);
    root.appendChild(card);
  }

  function renderCreateProtocol(root) {
    const card = el("section", { class: "adm-carte" });
    card.innerHTML = `<h2>Créer un nouveau protocole</h2><p class="petit">Le protocole créé sera marqué « modifié, non validé SDIS » avec calculs de dose désactivés, et intégré à la liste et à la recherche.</p>`;

    let mode = "vide";
    const modesBox = el("div", { class: "adm-modes", role: "group", "aria-label": "Base de départ" });
    const modesDef = [
      ["vide", "Gabarit vide", "Code, titre, public et départ à construire de zéro"],
      ["modele", "Modèle structuré", "Rubriques PISU pré-remplies et logigramme type"],
      ["copie", "Copie d'un protocole", "Dupliquer un protocole existant pour l'adapter"]
    ];

    const copyField = el("div", { class: "adm-champ", hidden: "" });
    const copySel = el("select", { id: "adm-copy-src" });
    Object.values(window.PISU_PAGES || {}).forEach(p => {
      copySel.appendChild(el("option", { value: p.code }, `${p.code} — ${p.titre}`));
    });
    copyField.append(el("label", { for: "adm-copy-src" }, "Protocole à copier"), copySel);

    const grid = el("div", { class: "adm-grille-form" });
    const fCode = el("div", { class: "adm-champ" }, `<label for="adm-new-code">Code (ex. 10A, 10E, EX-1)</label><input id="adm-new-code" type="text" maxlength="20" placeholder="10A">`);
    const fPub = el("div", { class: "adm-champ" }, `<label for="adm-new-pub">Public / rubrique</label><select id="adm-new-pub">${GROUPES.map(g => `<option value="${esc(g)}">${esc(g)}</option>`).join("")}</select>`);
    grid.append(fCode, fPub);
    const fTitre = el("div", { class: "adm-champ" }, `<label for="adm-new-titre">Titre du protocole</label><input id="adm-new-titre" type="text" maxlength="240" placeholder="Titre explicite du protocole">`);

    copySel.onchange = () => {
      const src = (window.PISU_PAGES || {})[copySel.value];
      if (src && GROUPES.includes(src.groupe)) fPub.querySelector("select").value = src.groupe;
      const tInput = fTitre.querySelector("input");
      if (src && !tInput.value.trim()) tInput.value = `Copie · ${src.titre}`;
    };

    modesDef.forEach(([id, titreM, sous]) => {
      const b = el("button", { type: "button", class: "adm-mode-btn", "data-mode-crea": id, "aria-pressed": String(id === mode) }, `<strong>${esc(titreM)}</strong><small>${esc(sous)}</small>`);
      b.onclick = () => {
        mode = id;
        modesBox.querySelectorAll(".adm-mode-btn").forEach(x => x.setAttribute("aria-pressed", String(x === b)));
        copyField.hidden = mode !== "copie";
        if (mode === "copie") copySel.onchange();
      };
      modesBox.appendChild(b);
    });

    const msg = el("div", { class: "adm-msg err", hidden: "" });
    const acts = el("div", { class: "adm-actions" });
    const btnCreate = el("button", { type: "button", class: "b adm-prim" }, "Créer et éditer");
    btnCreate.onclick = async () => {
      msg.hidden = true;
      const code = fCode.querySelector("input").value.trim().toUpperCase();
      const titre = fTitre.querySelector("input").value.trim();
      const groupe = fPub.querySelector("select").value;
      if (!validCode(code)) {
        msg.textContent = "Code invalide : utiliser lettres majuscules, chiffres ou tirets (ex. 10A, PROTO-1).";
        msg.hidden = false;
        return;
      }
      if ((window.PISU_PAGES || {})[code]) {
        msg.textContent = `Le code « ${code} » existe déjà. Choisir un nouveau code ou éditer ${code} depuis le panneau.`;
        msg.hidden = false;
        return;
      }
      try {
        const page = buildNewProtocolTemplate(mode, code, titre, groupe, copySel.value);
        await saveProtocol(page, "creation", `Création (${mode}) : ${titre}`);
        notifyChanged();
        appHooks?.toast?.(`Protocole ${code} créé`);
        location.hash = `#/admin/editer/${encodeURIComponent(code)}`;
      } catch (err) {
        msg.textContent = err.message || String(err);
        msg.hidden = false;
      }
    };
    acts.append(btnCreate, el("a", { class: "b", href: "#/admin" }, "Annuler"));
    card.append(modesBox, copyField, grid, fTitre, msg, acts);
    root.appendChild(card);
  }

  function renderExportImport(root) {
    const expCard = el("section", { class: "adm-carte" });
    expCard.innerHTML = `<h2>Exporter les protocoles locaux (JSON versionné + SHA-256)</h2>`
      + `<p class="petit">L'export inclut les protocoles modifiés/créés et leur historique avec une empreinte SHA-256 vérifiée à l'import. Aucune donnée personnelle ni code secret n'y figure.</p>`;
    const expSelWrap = el("div", { class: "adm-champ" });
    const expSel = el("select", { "aria-label": "Portée de l'export" });
    expSel.appendChild(el("option", { value: "" }, `Tous les protocoles locaux (${localRecords.size})`));
    for (const [code, rec] of localRecords.entries()) {
      expSel.appendChild(el("option", { value: code }, `${code} — ${rec.page.titre}`));
    }
    expSelWrap.appendChild(expSel);
    const expOut = el("div", { class: "adm-champ" }, `<label for="adm-exp-txt">Aperçu JSON exporté</label><textarea id="adm-exp-txt" readonly placeholder="Cliquer sur Générer / Télécharger l'export JSON"></textarea>`);
    const expMsg = el("div", { class: "adm-msg", hidden: "" });
    const expActs = el("div", { class: "adm-actions" });
    const btnGen = el("button", { type: "button", class: "b adm-prim" }, "Générer et télécharger le JSON");
    btnGen.onclick = async () => {
      expMsg.hidden = true;
      if (!localRecords.size) {
        expMsg.className = "adm-msg err";
        expMsg.textContent = "Aucune modification ou création locale à exporter.";
        expMsg.hidden = false;
        return;
      }
      const data = await buildExportObject(expSel.value || null);
      const json = JSON.stringify(data, null, 2);
      expOut.querySelector("textarea").value = json;
      const blob = new Blob([json], { type: "application/json" });
      const u = URL.createObjectURL(blob);
      const a = el("a", { href: u, download: `pisu44-local-${expSel.value || "complet"}-${new Date().toISOString().slice(0, 10)}.json` });
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(u), 2000);
      expMsg.className = "adm-msg ok";
      expMsg.textContent = `Export généré (${Object.keys(data.protocols).length} protocole(s), empreinte ${data.integrity.slice(0, 23)}…).`;
      expMsg.hidden = false;
    };
    expActs.append(btnGen, el("a", { class: "b", href: "#/admin" }, "← Retour à le panneau"));
    expCard.append(expSelWrap, expActs, expMsg, expOut);
    root.appendChild(expCard);

    const impCard = el("section", { class: "adm-carte" });
    impCard.innerHTML = `<h2>Importer un fichier JSON vérifié</h2>`
      + `<p class="petit">Vérifie le format « ${EXPORT_FORMAT} », la version (${EXPORT_VERSION}), l'empreinte SHA-256 et assainit tout le contenu HTML/images avant enregistrement hors ligne.</p>`;
    const fileField = el("div", { class: "adm-champ" }, `<label for="adm-imp-file">Choisir un fichier .json</label><input id="adm-imp-file" type="file" accept=".json,application/json">`);
    const txtField = el("div", { class: "adm-champ" }, `<label for="adm-imp-txt">Ou coller le contenu JSON vérifié</label><textarea id="adm-imp-txt" placeholder='{"format":"pisu44-admin","version":1,...}'></textarea>`);
    const impMsg = el("div", { class: "adm-msg", hidden: "" });
    fileField.querySelector("input").onchange = async e => {
      const f = e.target.files?.[0];
      if (!f) return;
      if (f.size > 15 * 1024 * 1024) {
        impMsg.className = "adm-msg err";
        impMsg.textContent = "Fichier trop volumineux.";
        impMsg.hidden = false;
        return;
      }
      txtField.querySelector("textarea").value = await f.text();
    };
    const impActs = el("div", { class: "adm-actions" });
    const btnImp = el("button", { type: "button", class: "b adm-prim" }, "Vérifier et importer");
    btnImp.onclick = async () => {
      impMsg.hidden = true;
      try {
        const codes = await importJsonString(txtField.querySelector("textarea").value);
        impMsg.className = "adm-msg ok";
        impMsg.textContent = `Import vérifié appliqué : ${codes.join(", ")}.`;
        impMsg.hidden = false;
        appHooks?.toast?.(`Import réussi (${codes.length})`);
      } catch (err) {
        impMsg.className = "adm-msg err";
        impMsg.textContent = err.message || String(err);
        impMsg.hidden = false;
      }
    };
    impActs.appendChild(btnImp);
    impCard.append(fileField, txtField, impMsg, impActs);
    root.appendChild(impCard);
  }

  function renderHistory(root, code) {
    const p = (window.PISU_PAGES || {})[code] || ORIG_PAGES[code];
    const card = el("section", { class: "adm-carte" });
    card.innerHTML = `<h2>Historique local · ${esc(code)}${p ? " — " + esc(p.titre) : ""}</h2>`;
    const topActs = el("div", { class: "adm-actions" });
    if ((window.PISU_PAGES || {})[code]) {
      topActs.append(
        el("a", { class: "b adm-prim", href: `#/admin/editer/${encodeURIComponent(code)}` }, "Éditer ce protocole"),
        el("a", { class: "b", href: `#/p/${encodeURIComponent(code)}` }, "Voir la page")
      );
    }
    if (ORIG_PAGES[code] && localRecords.has(code)) {
      const revBtn = el("button", { type: "button", class: "b adm-dan" }, "Retour à l'original SDIS");
      revBtn.onclick = async () => {
        if (!revBtn.dataset.c) { revBtn.dataset.c = "1"; revBtn.textContent = "Confirmer le retour à l'original ?"; return; }
        await revertToOriginal(code);
        appHooks?.toast?.(`${code} rétabli à l'original SDIS`);
        location.hash = `#/p/${encodeURIComponent(code)}`;
      };
      topActs.appendChild(revBtn);
    }
    topActs.appendChild(el("a", { class: "b", href: "#/admin" }, "← Panneau"));
    card.appendChild(topActs);

    const listWrap = el("div", { style: "margin-top:12px" }, `<p class="petit">Chargement de l'historique…</p>`);
    card.appendChild(listWrap);
    root.appendChild(card);

    idbGetHistoryForCode(code).then(entries => {
      listWrap.innerHTML = "";
      if (!entries.length) {
        listWrap.appendChild(el("p", { class: "petit" }, "Aucune révision locale enregistrée pour cette page."));
        return;
      }
      const ul = el("ul", { class: "adm-hist-l" });
      entries.forEach(ent => {
        const li = el("li");
        const dt = new Date(ent.ts).toLocaleString("fr-FR");
        li.appendChild(el("div", { class: "adm-hist-meta" }, `<b>${esc(dt)} · ${esc(ent.action)}</b><small>${esc(ent.summary || "")}</small>`));
        if (ent.snapshot) {
          const bRest = el("button", { type: "button", class: "b" }, "Restaurer cette version");
          bRest.onclick = async () => {
            await restoreHistoryEntry(ent);
            appHooks?.toast?.(`Version du ${dt} restaurée`);
            renderPageAdmin(`historique/${code}`);
          };
          li.appendChild(bRest);
        }
        ul.appendChild(li);
      });
      listWrap.appendChild(ul);
    });
  }

  // ------------------------------------------------------------- Éditeur complet d'un protocole (Fiche, Logigramme, Protocole)
  function buildRichEditor(initialHtml, label) {
    const wrap = el("div", { class: "adm-rich-wrap" });
    const bar = el("div", { class: "adm-outils", role: "toolbar", "aria-label": `Outils d'édition ${label}` });
    const surface = el("div", {
      class: "adm-rich fiche",
      contenteditable: "true",
      spellcheck: "true",
      "aria-label": `Contenu ${label}`
    }, sanitizeHtml(initialHtml || ""));

    let savedRange = null;
    const saveSelection = () => {
      const sel = window.getSelection();
      if (sel && sel.rangeCount > 0 && surface.contains(sel.anchorNode)) {
        savedRange = sel.getRangeAt(0).cloneRange();
      }
    };
    surface.addEventListener("keyup", saveSelection);
    surface.addEventListener("mouseup", saveSelection);
    surface.addEventListener("touchend", saveSelection);

    const insertNodeAtCursor = node => {
      surface.focus();
      const sel = window.getSelection();
      if (savedRange && surface.contains(savedRange.commonAncestorContainer)) {
        sel.removeAllRanges();
        sel.addRange(savedRange);
      }
      if (sel && sel.rangeCount > 0 && surface.contains(sel.anchorNode)) {
        const range = sel.getRangeAt(0);
        let topBlock = range.startContainer;
        while (topBlock && topBlock.parentNode !== surface && topBlock !== surface) topBlock = topBlock.parentNode;
        if (topBlock && topBlock !== surface && /^(P|H2|H3|H4|UL|OL|TABLE|FIGURE|DIV)$/.test(topBlock.tagName)) {
          topBlock.after(node);
        } else {
          range.deleteContents();
          range.insertNode(node);
        }
      } else {
        surface.appendChild(node);
      }
      const r = document.createRange();
      r.selectNodeContents(node);
      r.collapse(false);
      sel?.removeAllRanges();
      sel?.addRange(r);
      savedRange = r.cloneRange();
    };

    const activeCell = () => {
      const sel = window.getSelection();
      let n = (sel && sel.rangeCount && sel.anchorNode) || savedRange?.startContainer || null;
      if (n && n.nodeType === Node.TEXT_NODE) n = n.parentElement;
      return n && surface.contains(n) ? n.closest("td, th") : surface.querySelector("table tbody td, table tr td");
    };

    const addBtn = (txt, title, fn) => {
      const b = el("button", { type: "button", class: "adm-outil", title }, txt);
      b.onmousedown = e => e.preventDefault();
      b.onclick = fn;
      bar.appendChild(b);
    };

    addBtn("H2", "Insérer un titre H2", () => insertNodeAtCursor(el("h2", {}, "Titre de section")));
    addBtn("H3", "Insérer un sous-titre H3", () => insertNodeAtCursor(el("h3", {}, "<strong>Sous-titre</strong>")));
    addBtn("H4", "Insérer un sous-titre H4", () => insertNodeAtCursor(el("h4", {}, "Point clé")));
    addBtn("¶ Texte", "Insérer un paragraphe", () => insertNodeAtCursor(el("p", {}, "Nouveau paragraphe.")));
    addBtn("Gras", "Mettre en gras", () => { surface.focus(); document.execCommand?.("bold"); });
    addBtn("Ital.", "Mettre en italique", () => { surface.focus(); document.execCommand?.("italic"); });
    addBtn("Alerte", "Encadré alerte / actes", () => insertNodeAtCursor(el("p", { class: "callout warning" }, "Point de vigilance ou acte secouriste")));
    addBtn("Inclusion", "Encadré inclusion", () => insertNodeAtCursor(el("p", { class: "callout success" }, "Critère d'inclusion")));
    addBtn("Exclusion", "Encadré exclusion", () => insertNodeAtCursor(el("p", { class: "callout danger" }, "Critère d'exclusion")));
    addBtn("Bilan", "Encadré bilan", () => insertNodeAtCursor(el("p", { class: "callout info" }, "Élément de bilan")));
    addBtn("• Liste", "Insérer une liste à puces", () => insertNodeAtCursor(el("ul", {}, "<li>Premier point</li><li>Deuxième point</li>")));
    addBtn("1. Liste", "Insérer une liste numérotée", () => insertNodeAtCursor(el("ol", {}, "<li>Étape 1</li><li>Étape 2</li>")));
    addBtn("+ Puce", "Ajouter un élément à la dernière liste", () => {
      const sel = window.getSelection();
      let n = sel?.anchorNode;
      if (n?.nodeType === Node.TEXT_NODE) n = n.parentElement;
      const list = (n && surface.contains(n) && n.closest("ul, ol")) || surface.querySelector("ul:last-of-type, ol:last-of-type");
      if (list) {
        const li = el("li", {}, "Nouvel élément");
        list.appendChild(li);
      } else {
        insertNodeAtCursor(el("ul", {}, "<li>Nouvel élément</li>"));
      }
    });
    addBtn("+ Tableau", "Insérer un tableau", () => {
      insertNodeAtCursor(el("table", {}, "<thead><tr><th>Colonne 1</th><th>Colonne 2</th><th>Colonne 3</th></tr></thead><tbody><tr><td>Valeur 1</td><td>Valeur 2</td><td>Valeur 3</td></tr><tr><td>Valeur 4</td><td>Valeur 5</td><td>Valeur 6</td></tr></tbody>"));
    });
    addBtn("+ Ligne", "Ajouter une ligne au tableau", () => {
      const cell = activeCell();
      const tbl = cell?.closest("table") || surface.querySelector("table");
      if (!tbl) return;
      const cols = tbl.rows[0]?.cells.length || 3;
      const tbody = tbl.tBodies[0] || tbl.createTBody();
      const tr = tbody.insertRow();
      for (let i = 0; i < cols; i++) { const td = tr.insertCell(); td.textContent = "—"; }
    });
    addBtn("− Ligne", "Supprimer la ligne courante du tableau", () => {
      const cell = activeCell();
      const tr = cell?.closest("tr");
      const tbl = tr?.closest("table");
      if (!tr || !tbl) return;
      if (tbl.rows.length <= 1) tbl.remove();
      else tr.remove();
    });
    addBtn("+ Col", "Ajouter une colonne au tableau", () => {
      const cell = activeCell();
      const tbl = cell?.closest("table") || surface.querySelector("table");
      if (!tbl) return;
      [...tbl.rows].forEach((r, idx) => {
        const c = el(idx === 0 && r.parentElement.tagName === "THEAD" ? "th" : "td", {}, idx === 0 ? "Entête" : "—");
        r.appendChild(c);
      });
    });
    addBtn("− Col", "Supprimer la dernière colonne du tableau", () => {
      const cell = activeCell();
      const tbl = cell?.closest("table") || surface.querySelector("table");
      if (!tbl || (tbl.rows[0]?.cells.length || 0) <= 1) return;
      const idx = cell ? cell.cellIndex : tbl.rows[0].cells.length - 1;
      [...tbl.rows].forEach(r => { if (r.cells[idx]) r.deleteCell(idx); });
    });

    // Insertion d'image locale sûre (ré-encodée par canvas) ou icône PISU
    const fileInput = el("input", { type: "file", accept: "image/png,image/jpeg,image/webp,image/gif", hidden: "" });
    const imgStatus = el("div", { class: "adm-msg err", hidden: "" });
    addBtn("🖼 Image", "Importer une image sûre (PNG/JPEG/WebP)", () => fileInput.click());
    fileInput.onchange = async () => {
      const f = fileInput.files?.[0];
      fileInput.value = "";
      if (!f) return;
      imgStatus.hidden = true;
      try {
        const { dataUrl, width, height } = await processSafeImageFile(f);
        const fig = el("figure", { class: "photo" }, `<img src="${dataUrl}" alt="${esc(f.name.replace(/\.[^.]+$/, ""))}" width="${width}" height="${height}" loading="lazy"><figcaption>Illustration locale (${esc(f.name.replace(/\.[^.]+$/, ""))})</figcaption>`);
        insertNodeAtCursor(fig);
      } catch (err) {
        imgStatus.textContent = err.message || String(err);
        imgStatus.hidden = false;
      }
    };

    const icoSel = el("select", { class: "adm-outil", "aria-label": "Insérer une icône PISU" }, `<option value="">+ Icône PISU</option>` + ICONES_PISU.map(([src, nom]) => `<option value="${src}">${esc(nom)}</option>`).join(""));
    icoSel.onchange = () => {
      if (!icoSel.value) return;
      const found = ICONES_PISU.find(([s]) => s === icoSel.value);
      insertNodeAtCursor(el("h3", {}, `<img src="${icoSel.value}" alt="" width="40" height="42"> <strong>${esc((found?.[1] || "RUBRIQUE").toUpperCase())}</strong>`));
      icoSel.value = "";
    };
    bar.appendChild(icoSel);

    wrap.append(bar, fileInput, imgStatus, surface);
    return {
      el: wrap,
      getHtml: () => sanitizeHtml(surface.innerHTML),
      setHtml: html => { surface.innerHTML = sanitizeHtml(html); }
    };
  }

  function autoLayoutLogi(L) {
    if (!L || !L.nodes.length) return;
    const out = {};
    L.edges.forEach(e => (out[e.s] = out[e.s] || []).push(e));
    const level = {};
    const cols = {};
    const start = L.nodes.some(n => n.id === L.start) ? L.start : L.nodes[0].id;
    const q = [start];
    level[start] = 0;
    while (q.length) {
      const u = q.shift();
      (out[u] || []).forEach(e => {
        if (!(e.t in level)) {
          level[e.t] = level[u] + 1;
          q.push(e.t);
        }
      });
    }
    let maxLvl = Math.max(0, ...Object.values(level));
    L.nodes.forEach(n => {
      if (!(n.id in level)) level[n.id] = ++maxLvl;
      const lv = level[n.id];
      (cols[lv] = cols[lv] || []).push(n);
    });
    for (const [lvStr, list] of Object.entries(cols)) {
      const lv = +lvStr;
      const totalW = list.length * 250;
      const startX = Math.max(20, Math.round((620 - totalW) / 2));
      list.forEach((n, idx) => {
        n.x = startX + idx * 250;
        n.y = 20 + lv * 115;
      });
    }
  }

  function buildLogiEditor(draftPage, code) {
    const container = el("div", { class: "adm-logi-ed" });
    let selId = draftPage.logi?.start || draftPage.logi?.nodes?.[0]?.id || null;
    let connectFromId = null;

    function ensureNormalizedCoords(L) {
      if (!L || !L.nodes.length) return;
      // Normalise une seule fois si les coordonnées PDF sont négatives ou trop espacées
      const maxX = Math.max(...L.nodes.map(n => n.x || 0));
      const minX = Math.min(...L.nodes.map(n => n.x || 0));
      if (minX < 0 || maxX > 1400) autoLayoutLogi(L);
    }
    if (draftPage.logi) ensureNormalizedCoords(draftPage.logi);

    function render() {
      container.innerHTML = "";
      const L = draftPage.logi;
      if (!L || !L.nodes.length) {
        const emptyCard = el("div", { class: "adm-carte" }, `<p>Ce protocole n'a pas encore de logigramme.</p>`);
        const bAdd = el("button", { type: "button", class: "b adm-prim" }, "+ Créer un logigramme pour ce protocole");
        bAdd.onclick = () => {
          draftPage.logi = sanitizeLogi({
            start: "depart",
            nodes: [{ id: "depart", k: "titre", txt: draftPage.titre || code, x: 180, y: 24, w: 240, h: 72, meds: [] }],
            edges: [],
            notes: []
          });
          selId = "depart";
          render();
        };
        emptyCard.appendChild(bAdd);
        container.appendChild(emptyCard);
        return;
      }

      if (!L.nodes.some(n => n.id === selId)) selId = L.start || L.nodes[0].id;
      if (!L.nodes.some(n => n.id === L.start)) L.start = L.nodes[0].id;

      // 1. Palette d'ajout de tous les types de nœuds + mode liaison + auto-layout
      const pal = el("div", { class: "adm-palette", role: "toolbar", "aria-label": "Ajouter un nœud au logigramme" });
      const addKinds = [
        ["titre", "+ Départ", "Départ du protocole"],
        ["action", "+ Action", "Nouvelle action infirmière"],
        ["question", "+ Décision oui/non", "Critère à évaluer ?"],
        ["widget", "+ Widget / info-bulle", "Repère clinique (toucher pour le détail)"],
        ["appel", "+ Appel 15", "15"],
        ["medicament", "+ Lien médicament", "Administration médicament"],
        ["fin", "+ Fin", "Fin de prise en charge / orientation"]
      ];
      addKinds.forEach(([k, lab, defTxt]) => {
        const b = el("button", { type: "button", class: "adm-pal-btn", "data-add-node": k }, lab);
        b.onclick = () => {
          let idx = L.nodes.length + 1;
          let newId = `${k.slice(0, 3)}${idx}`;
          while (L.nodes.some(n => n.id === newId)) newId = `${k.slice(0, 3)}${++idx}`;
          const cur = L.nodes.find(n => n.id === selId) || L.nodes[L.nodes.length - 1];
          const outCount = cur ? L.edges.filter(e => e.s === cur.id).length : 0;
          const nx = cur ? Math.max(20, cur.x + (outCount ? outCount * 240 - 120 : 0)) : 180;
          const ny = cur ? cur.y + 120 : 24;
          const meds = k === "medicament" ? ["M19"] : [];
          const txt = k === "medicament" ? "Administration médicament M19" : defTxt;
          const node = {
            id: newId,
            k,
            txt,
            html: nodeHtmlFromTxt(txt, meds),
            x: nx,
            y: ny,
            w: 220,
            h: 72,
            meds,
            liens: [],
            infoTitre: k === "widget" ? "Info-bulle" : "",
            info: k === "widget" ? "<p>Précision ou aide à la décision affichée au toucher.</p>" : "",
            customFill: "",
            customStroke: "",
            customColor: ""
          };
          L.nodes.push(node);
          if (k === "titre" && L.nodes.length === 1) L.start = newId;
          else if (cur && cur.k !== "fin" && k !== "titre") {
            let edgeLabel = "";
            if (cur.k === "question") {
              const existingLabels = L.edges.filter(e => e.s === cur.id).map(e => e.label.toUpperCase());
              edgeLabel = !existingLabels.includes("OUI") ? "OUI" : !existingLabels.includes("NON") ? "NON" : "";
            }
            L.edges.push({ id: `e_${Date.now().toString(36)}`, s: cur.id, t: newId, label: edgeLabel, arrow: true });
          }
          selId = newId;
          render();
        };
        pal.appendChild(b);
      });

      const bConn = el("button", { type: "button", class: "adm-pal-btn" + (connectFromId ? " actif" : ""), "data-connect-mode": "1" }, connectFromId ? `🔗 Choisir la cible depuis « ${connectFromId} » (annuler)` : "🔗 Relier 2 nœuds");
      bConn.onclick = () => {
        connectFromId = connectFromId ? null : (selId || L.start);
        render();
      };
      const bAuto = el("button", { type: "button", class: "adm-pal-btn" }, "📐 Réorganiser");
      bAuto.onclick = () => { autoLayoutLogi(L); render(); };
      pal.append(bConn, bAuto);
      container.appendChild(pal);

      // 2. Grille : Canevas interactif à gauche + Inspecteur complet à droite
      const grid = el("div", { class: "adm-logi-grille" });

      // 2a. Canevas SVG + boîtes déplaçables au doigt ou à la souris
      const scroller = el("div", { class: "adm-canvas-sc" });
      const canvasW = Math.max(600, ...L.nodes.map(n => (n.x || 0) + 260));
      const canvasH = Math.max(440, ...L.nodes.map(n => (n.y || 0) + 130));
      const canvas = el("div", { class: "adm-canvas", style: `width:${canvasW}px;height:${canvasH}px` });
      const svgNS = "http://www.w3.org/2000/svg";
      const svg = document.createElementNS(svgNS, "svg");
      svg.setAttribute("class", "adm-edges-svg");
      svg.setAttribute("width", String(canvasW));
      svg.setAttribute("height", String(canvasH));
      svg.innerHTML = `<defs><marker id="adm-arr" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 1 L 10 5 L 0 9 z" fill="currentColor"/></marker></defs>`;

      const drawEdges = () => {
        while (svg.childNodes.length > 1) svg.lastChild.remove();
        const byId = Object.fromEntries(L.nodes.map(n => [n.id, n]));
        L.edges.forEach(e => {
          const s = byId[e.s], t = byId[e.t];
          if (!s || !t) return;
          const x1 = (s.x || 0) + 110, y1 = (s.y || 0) + 64;
          const x2 = (t.x || 0) + 110, y2 = (t.y || 0);
          const midY = Math.round((y1 + y2) / 2);
          const path = document.createElementNS(svgNS, "path");
          const cls = /^OUI/i.test(e.label) ? "oui" : /^NON/i.test(e.label) ? "non" : "";
          path.setAttribute("class", "adm-edge-line " + cls);
          path.setAttribute("d", `M ${x1} ${y1} C ${x1} ${midY}, ${x2} ${midY}, ${x2} ${y2}`);
          path.setAttribute("marker-end", "url(#adm-arr)");
          svg.appendChild(path);
          if (e.label) {
            const tx = document.createElementNS(svgNS, "text");
            tx.setAttribute("class", "adm-edge-lab");
            tx.setAttribute("x", String(Math.round((x1 + x2) / 2)));
            tx.setAttribute("y", String(midY - 4));
            tx.setAttribute("text-anchor", "middle");
            tx.textContent = e.label;
            svg.appendChild(tx);
          }
        });
      };

      canvas.appendChild(svg);
      const reachable = new Set([L.start]);
      {
        const q = [L.start];
        while (q.length) {
          const u = q.shift();
          L.edges.forEach(e => { if (e.s === u && !reachable.has(e.t)) { reachable.add(e.t); q.push(e.t); } });
        }
      }
      L.nodes.forEach(n => {
        const typeLabel = TYPES_NOEUDS.find(([k]) => k === n.k)?.[1] || n.k;
        const orphan = !reachable.has(n.id) && !(L.notes || []).includes(n.id);
        const box = el("div", {
          class: `adm-node k-${n.k}${n.id === selId ? " sel" : ""}`,
          "data-node-id": n.id,
          style: `left:${n.x || 0}px;top:${n.y || 0}px`
        });
        if (n.customFill) box.style.backgroundColor = n.customFill;
        if (n.customStroke) box.style.borderColor = n.customStroke;
        if (n.customColor) box.style.color = n.customColor;
        box.innerHTML = `<div class="adm-node-meta"><span>${n.id === L.start ? "★ DÉPART · " : orphan ? "⚠ NON RELIÉ · " : ""}${esc(typeLabel)}</span><span>${(n.meds || []).join(", ")}</span></div>`
          + `<div class="adm-node-txt">${esc(n.k === "appel" && /^\s*15\s*$/.test(n.txt) ? "☎ Appel 15" : n.txt || "(vide)")}</div>`;

        let drag = null;
        box.addEventListener("pointerdown", ev => {
          if (ev.button !== 0 && ev.pointerType === "mouse") return;
          if (connectFromId) {
            ev.stopPropagation();
            if (connectFromId !== n.id) {
              const srcNode = L.nodes.find(x => x.id === connectFromId);
              let lbl = "";
              if (srcNode?.k === "question") {
                const used = L.edges.filter(e => e.s === connectFromId).map(e => e.label.toUpperCase());
                lbl = !used.includes("OUI") ? "OUI" : !used.includes("NON") ? "NON" : "";
              }
              if (!L.edges.some(e => e.s === connectFromId && e.t === n.id)) {
                L.edges.push({ id: `e_${Date.now().toString(36)}`, s: connectFromId, t: n.id, label: lbl, arrow: true });
              }
              selId = connectFromId;
              connectFromId = null;
              render();
            }
            return;
          }
          drag = { x0: ev.clientX, y0: ev.clientY, nx0: n.x || 0, ny0: n.y || 0, moved: false };
          box.setPointerCapture(ev.pointerId);
        });
        box.addEventListener("pointermove", ev => {
          if (!drag) return;
          const dx = ev.clientX - drag.x0, dy = ev.clientY - drag.y0;
          if (!drag.moved && Math.hypot(dx, dy) < 5) return;
          drag.moved = true;
          n.x = Math.max(0, Math.round((drag.nx0 + dx) / 10) * 10);
          n.y = Math.max(0, Math.round((drag.ny0 + dy) / 10) * 10);
          box.style.left = n.x + "px";
          box.style.top = n.y + "px";
          drawEdges();
          const xInp = container.querySelector("#adm-nx"), yInp = container.querySelector("#adm-ny");
          if (n.id === selId && xInp && yInp) { xInp.value = String(n.x); yInp.value = String(n.y); }
        });
        const endDrag = () => {
          if (!drag) return;
          const wasMoved = drag.moved;
          drag = null;
          if (!wasMoved && selId !== n.id) {
            selId = n.id;
            render();
          } else if (wasMoved) {
            refreshPreview();
          }
        };
        box.addEventListener("pointerup", endDrag);
        box.addEventListener("pointercancel", () => { drag = null; });
        canvas.appendChild(box);
      });
      drawEdges();
      scroller.appendChild(canvas);
      grid.appendChild(scroller);

      // 2b. Inspecteur du nœud sélectionné
      const cur = L.nodes.find(n => n.id === selId) || L.nodes[0];
      const insp = el("div", { class: "adm-carte adm-inspecteur" });
      insp.innerHTML = `<h3>Nœud sélectionné : <code>${esc(cur.id)}</code></h3>`;

      // Sélecteur rapide de nœud (pratique sur mobile)
      const selNodeField = el("div", { class: "adm-champ" });
      const selNode = el("select", { "aria-label": "Choisir un nœud du logigramme" });
      L.nodes.forEach(x => {
        const first = (x.txt || "").split("\n")[0].slice(0, 42);
        selNode.appendChild(el("option", { value: x.id, ...(x.id === cur.id ? { selected: "selected" } : {}) }, `${x.id === L.start ? "★ " : ""}[${x.k}] ${first || x.id}`));
      });
      selNode.onchange = () => { selId = selNode.value; render(); };
      selNodeField.append(el("label", {}, "Naviguer entre les nœuds"), selNode);
      insp.appendChild(selNodeField);

      // Type + bouton Départ
      const rowType = el("div", { class: "adm-grille-form" });
      const fKind = el("div", { class: "adm-champ" });
      const sKind = el("select", { id: "adm-n-kind" }, TYPES_NOEUDS.map(([k, l]) => `<option value="${k}"${k === cur.k ? " selected" : ""}>${esc(l)}</option>`).join(""));
      sKind.onchange = () => {
        cur.k = sKind.value;
        if (cur.k === "appel" && !cur.txt.trim()) { cur.txt = "15"; cur.html = "15"; }
        render();
      };
      fKind.append(el("label", { for: "adm-n-kind" }, "Type de nœud"), sKind);
      rowType.appendChild(fKind);

      const fStart = el("div", { class: "adm-champ" });
      const bStart = el("button", { type: "button", class: "b" + (L.start === cur.id ? " adm-prim" : "") }, L.start === cur.id ? "★ Nœud de départ actif" : "Définir comme départ");
      bStart.onclick = () => { L.start = cur.id; render(); };
      fStart.append(el("label", {}, "Entrée du logigramme"), bStart);
      rowType.appendChild(fStart);
      insp.appendChild(rowType);

      // Texte du nœud
      const fTxt = el("div", { class: "adm-champ" }, `<label for="adm-n-txt">Texte du nœud</label><textarea id="adm-n-txt"></textarea>`);
      const taTxt = fTxt.querySelector("textarea");
      taTxt.value = cur.txt || "";
      taTxt.oninput = () => {
        cur.txt = taTxt.value;
        cur.html = cur.k === "appel" && /^\s*15\s*$/.test(cur.txt) ? "15" : nodeHtmlFromTxt(cur.txt, cur.meds);
        const domBox = canvas.querySelector(`[data-node-id="${CSS.escape(cur.id)}"] .adm-node-txt`);
        if (domBox) domBox.textContent = cur.k === "appel" && /^\s*15\s*$/.test(cur.txt) ? "☎ Appel 15" : cur.txt || "(vide)";
        refreshPreview();
      };
      insp.appendChild(fTxt);

      // Info-bulle / Widget associé au nœud
      const fInfoT = el("div", { class: "adm-champ" }, `<label for="adm-n-infot">Titre du widget / info-bulle (optionnel)</label><input id="adm-n-infot" type="text" placeholder="Ex. Points de surveillance">`);
      fInfoT.querySelector("input").value = cur.infoTitre || "";
      fInfoT.querySelector("input").oninput = e => { cur.infoTitre = e.target.value; refreshPreview(); };
      const fInfo = el("div", { class: "adm-champ" }, `<label for="adm-n-info">Contenu du widget / info-bulle (affiché au toucher/survol)</label><textarea id="adm-n-info" placeholder="Détail, rappel ou aide contextuelle…"></textarea>`);
      const plainInfo = (() => { const d = el("div", {}, cur.info || ""); return d.textContent || ""; })();
      fInfo.querySelector("textarea").value = plainInfo;
      fInfo.querySelector("textarea").oninput = e => {
        const v = e.target.value.trim();
        cur.info = v ? v.split(/\r?\n/).map(l => `<p>${esc(l)}</p>`).join("") : "";
        refreshPreview();
      };
      insp.append(fInfoT, fInfo);

      // Couleurs du nœud (préréglages + sélecteurs personnalisés)
      const fCoul = el("div", { class: "adm-champ" }, `<label>Couleur du nœud</label>`);
      const coulRow = el("div", { class: "adm-couleurs" });
      PALETTES.forEach(p => {
        const active = (cur.customFill || "") === p.fill && (cur.customStroke || "") === p.stroke;
        const cb = el("button", {
          type: "button",
          class: "adm-coul-btn",
          "data-palette": p.id,
          "aria-pressed": String(active),
          style: p.fill ? `background:${p.fill};border-color:${p.stroke};color:${p.color}` : ""
        }, p.lab);
        cb.onclick = () => {
          cur.customFill = p.fill;
          cur.customStroke = p.stroke;
          cur.customColor = p.color;
          render();
        };
        coulRow.appendChild(cb);
      });
      fCoul.appendChild(coulRow);
      const customPick = el("div", { class: "adm-actions", style: "margin-top:6px" });
      const mkColorInput = (lab, prop, fallback) => {
        const lbl = el("label", { style: "display:inline-flex;align-items:center;gap:6px;min-height:44px;font-size:13px;font-weight:700" }, `${lab} `);
        const inp = el("input", { type: "color", value: cur[prop] || fallback, style: "width:44px;height:44px;border:none;background:none;cursor:pointer" });
        inp.oninput = () => { cur[prop] = inp.value; render(); };
        lbl.appendChild(inp);
        return lbl;
      };
      customPick.append(
        mkColorInput("Fond", "customFill", "#fff3cd"),
        mkColorInput("Bord", "customStroke", "#d6a400"),
        mkColorInput("Texte", "customColor", "#1f2328")
      );
      fCoul.appendChild(customPick);
      insp.appendChild(fCoul);

      // Liens vers fiches médicament M1..M20 & autres pages
      const fMeds = el("div", { class: "adm-champ" }, `<label>Liens vers fiches médicament (M1 à M20)</label>`);
      const medsWrap = el("div", { class: "adm-meds-liste" });
      Object.values(window.PISU_MEDS || {}).forEach(m => {
        const on = (cur.meds || []).includes(m.code);
        const mb = el("button", { type: "button", class: "adm-med-chip", "data-med-chip": m.code, "aria-pressed": String(on) }, `${m.code} · ${m.dci}`);
        mb.onclick = () => {
          cur.meds = cur.meds || [];
          if (cur.meds.includes(m.code)) cur.meds = cur.meds.filter(x => x !== m.code);
          else cur.meds.push(m.code);
          cur.html = cur.k === "appel" && /^\s*15\s*$/.test(cur.txt) ? "15" : nodeHtmlFromTxt(cur.txt, cur.meds);
          render();
        };
        medsWrap.appendChild(mb);
      });
      fMeds.appendChild(medsWrap);
      insp.appendChild(fMeds);

      // Liens personnalisés vers un autre protocole ou une fiche technique
      const fLiens = el("div", { class: "adm-champ" }, `<label>Renvois vers un autre protocole ou fiche technique</label>`);
      (cur.liens || []).forEach((ln, liIdx) => {
        const lr = el("div", { class: "adm-edge-row" }, `<span style="flex:1">${esc(ln.lab)} (<code>${esc(ln.href)}</code>)</span>`);
        const bx = el("button", { type: "button", class: "b adm-dan", "aria-label": "Retirer ce renvoi" }, "×");
        bx.onclick = () => { cur.liens.splice(liIdx, 1); render(); };
        lr.appendChild(bx);
        fLiens.appendChild(lr);
      });
      const addLienRow = el("div", { class: "adm-edge-row" });
      const selTargetPage = el("select", { "aria-label": "Cible du renvoi" }, `<option value="">Choisir un protocole / une fiche…</option>`);
      Object.values(window.PISU_PAGES || {}).filter(p => p.code !== code).forEach(p => {
        selTargetPage.appendChild(el("option", { value: `#/p/${p.code}|Ouvrir ${p.code}` }, `Protocole ${p.code} · ${p.titre}`));
      });
      (window.PISU_TECH?.fiches || []).forEach(f => {
        selTargetPage.appendChild(el("option", { value: `#/t/${f.id}|Fiche ${f.titre}` }, `Technique · ${f.titre}`));
      });
      const bAddLien = el("button", { type: "button", class: "b" }, "+ Renvoi");
      bAddLien.onclick = () => {
        if (!selTargetPage.value) return;
        const [href, lab] = selTargetPage.value.split("|");
        cur.liens = cur.liens || [];
        if (!cur.liens.some(x => x.href === href)) cur.liens.push({ href, lab });
        render();
      };
      addLienRow.append(selTargetPage, bAddLien);
      fLiens.appendChild(addLienRow);
      insp.appendChild(fLiens);

      // Connexions sortantes du logigramme (flèches / branches OUI-NON)
      const fEdges = el("div", { class: "adm-champ" }, `<label>Flèches sortantes depuis ce nœud</label>`);
      const outEdges = L.edges.filter(e => e.s === cur.id);
      if (!outEdges.length) {
        fEdges.appendChild(el("p", { class: "petit" }, "Aucune flèche sortante depuis ce nœud."));
      }
      outEdges.forEach((edge, idxOut) => {
        const er = el("div", { class: "adm-edge-row" });
        const inpLab = el("input", { type: "text", value: edge.label || "", placeholder: cur.k === "question" ? "OUI / NON" : "Étiquette", "aria-label": "Étiquette de la flèche" });
        inpLab.oninput = () => { edge.label = inpLab.value.trim(); drawEdges(); refreshPreview(); };
        const selT = el("select", { "aria-label": "Nœud cible" });
        L.nodes.filter(x => x.id !== cur.id).forEach(x => {
          const first = (x.txt || "").split("\n")[0].slice(0, 32);
          selT.appendChild(el("option", { value: x.id, ...(x.id === edge.t ? { selected: "selected" } : {}) }, `→ [${x.k}] ${first || x.id}`));
        });
        selT.onchange = () => { edge.t = selT.value; render(); };
        if (cur.k === "question") {
          const bOui = el("button", { type: "button", class: "b", title: "Étiquette OUI" }, "OUI");
          bOui.onclick = () => { edge.label = "OUI"; render(); };
          const bNon = el("button", { type: "button", class: "b", title: "Étiquette NON" }, "NON");
          bNon.onclick = () => { edge.label = "NON"; render(); };
          er.append(bOui, bNon);
        }
        if (outEdges.length > 1 && idxOut > 0) {
          const bSwap = el("button", { type: "button", class: "b", title: "Déplacer cette branche avant" }, "⇄");
          bSwap.onclick = () => {
            const i1 = L.edges.indexOf(outEdges[idxOut - 1]);
            const i2 = L.edges.indexOf(edge);
            [L.edges[i1], L.edges[i2]] = [L.edges[i2], L.edges[i1]];
            render();
          };
          er.appendChild(bSwap);
        }
        const bDelE = el("button", { type: "button", class: "b adm-dan", "aria-label": "Supprimer cette flèche" }, "×");
        bDelE.onclick = () => {
          L.edges = L.edges.filter(x => x !== edge);
          render();
        };
        er.prepend(inpLab, selT);
        er.appendChild(bDelE);
        fEdges.appendChild(er);
      });

      // Ajouter une nouvelle flèche sortante
      const otherNodes = L.nodes.filter(x => x.id !== cur.id);
      if (otherNodes.length) {
        const addEdgeRow = el("div", { class: "adm-edge-row" });
        const newLab = el("input", { type: "text", placeholder: cur.k === "question" ? "OUI ou NON" : "Étiquette", "aria-label": "Étiquette nouvelle flèche" });
        const newTarget = el("select", { "aria-label": "Nœud cible à relier" });
        otherNodes.forEach(x => {
          const first = (x.txt || "").split("\n")[0].slice(0, 32);
          newTarget.appendChild(el("option", { value: x.id }, `→ [${x.k}] ${first || x.id}`));
        });
        const bAddE = el("button", { type: "button", class: "b" }, "+ Relier");
        bAddE.onclick = () => {
          const t = newTarget.value;
          if (!t) return;
          L.edges.push({ id: `e_${Date.now().toString(36)}`, s: cur.id, t, label: newLab.value.trim(), arrow: true });
          render();
        };
        addEdgeRow.append(newLab, newTarget, bAddE);
        fEdges.appendChild(addEdgeRow);
      }
      if (cur.k === "question") {
        const bBranches = el("button", { type: "button", class: "b", style: "margin-top:4px;min-height:44px" }, "+ Créer automatiquement deux branches OUI et NON");
        bBranches.onclick = () => {
          const base = Date.now().toString(36).slice(-4);
          const idOui = `oui_${base}`, idNon = `non_${base}`;
          L.nodes.push(
            { id: idOui, k: "action", txt: "Conduite si OUI", html: nodeHtmlFromTxt("Conduite si OUI"), x: Math.max(20, (cur.x || 180) - 140), y: (cur.y || 100) + 125, w: 220, h: 72, meds: [], liens: [] },
            { id: idNon, k: "action", txt: "Conduite si NON", html: nodeHtmlFromTxt("Conduite si NON"), x: (cur.x || 180) + 140, y: (cur.y || 100) + 125, w: 220, h: 72, meds: [], liens: [] }
          );
          L.edges.push(
            { id: `eo_${base}`, s: cur.id, t: idOui, label: "OUI", arrow: true },
            { id: `en_${base}`, s: cur.id, t: idNon, label: "NON", arrow: true }
          );
          render();
        };
        fEdges.appendChild(bBranches);
      }
      insp.appendChild(fEdges);

      // Déplacement X / Y + échange d'ordre dans le flux + Suppression du nœud
      const moveRow = el("div", { class: "adm-grille-form" });
      const fx = el("div", { class: "adm-champ" }, `<label for="adm-nx">Position X (canevas)</label><input id="adm-nx" type="number" step="10" value="${cur.x || 0}">`);
      const fy = el("div", { class: "adm-champ" }, `<label for="adm-ny">Position Y (canevas)</label><input id="adm-ny" type="number" step="10" value="${cur.y || 0}">`);
      fx.querySelector("input").oninput = e => {
        cur.x = Math.max(0, parseInt(e.target.value, 10) || 0);
        const b = canvas.querySelector(`[data-node-id="${CSS.escape(cur.id)}"]`);
        if (b) b.style.left = cur.x + "px";
        drawEdges();
      };
      fy.querySelector("input").oninput = e => {
        cur.y = Math.max(0, parseInt(e.target.value, 10) || 0);
        const b = canvas.querySelector(`[data-node-id="${CSS.escape(cur.id)}"]`);
        if (b) b.style.top = cur.y + "px";
        drawEdges();
      };
      moveRow.append(fx, fy);
      insp.appendChild(moveRow);

      const nodeActions = el("div", { class: "adm-actions" });
      // Monter / descendre dans une chaîne simple A -> cur -> B
      const inEdges = L.edges.filter(e => e.t === cur.id);
      if (inEdges.length === 1) {
        const parentNode = L.nodes.find(x => x.id === inEdges[0].s);
        if (parentNode && L.edges.filter(e => e.s === parentNode.id).length === 1 && parentNode.id !== L.start) {
          const bUp = el("button", { type: "button", class: "b" }, "↑ Monter avant l'étape précédente");
          bUp.onclick = () => {
            const grandIn = L.edges.filter(e => e.t === parentNode.id);
            const curOut = L.edges.filter(e => e.s === cur.id);
            grandIn.forEach(e => { e.t = cur.id; });
            inEdges[0].s = cur.id;
            inEdges[0].t = parentNode.id;
            curOut.forEach(e => { e.s = parentNode.id; });
            const ty = cur.y; cur.y = parentNode.y; parentNode.y = ty;
            render();
          };
          nodeActions.appendChild(bUp);
        }
      }
      if (L.nodes.length > 1) {
        const bDelNode = el("button", { type: "button", class: "b adm-dan", "data-delete-node": cur.id }, "🗑 Supprimer ce nœud");
        bDelNode.onclick = () => {
          const incoming = L.edges.filter(e => e.t === cur.id);
          const outgoing = L.edges.filter(e => e.s === cur.id);
          // Si le nœud supprimé est au milieu d'un fil unique A -> cur -> B, relie A -> B proprement
          if (incoming.length === 1 && outgoing.length === 1 && incoming[0].s !== outgoing[0].t) {
            const s = incoming[0].s, t = outgoing[0].t, lab = incoming[0].label || outgoing[0].label;
            if (!L.edges.some(e => e.s === s && e.t === t)) {
              L.edges.push({ id: `e_${Date.now().toString(36)}`, s, t, label: lab, arrow: true });
            }
          }
          L.edges = L.edges.filter(e => e.s !== cur.id && e.t !== cur.id);
          L.nodes = L.nodes.filter(x => x.id !== cur.id);
          L.notes = (L.notes || []).filter(id => id !== cur.id);
          if (L.start === cur.id) L.start = (outgoing[0]?.t && L.nodes.some(x => x.id === outgoing[0].t)) ? outgoing[0].t : L.nodes[0].id;
          selId = L.start;
          render();
        };
        nodeActions.appendChild(bDelNode);
      }
      insp.appendChild(nodeActions);
      grid.appendChild(insp);
      container.appendChild(grid);

      // 3. Aperçu interactif du logigramme en format poche
      const prevDetails = el("details", { class: "adm-carte", open: "" }, `<summary style="min-height:44px;display:flex;align-items:center;font-weight:900;cursor:pointer">Aperçu en direct du logigramme poche</summary><div class="adm-logi-prev"></div>`);
      container.appendChild(prevDetails);
      refreshPreview();
    }

    function refreshPreview() {
      const box = container.querySelector(".adm-logi-prev");
      if (!box || !draftPage.logi || !appHooks?.renderLogigramme) return;
      box.innerHTML = "";
      try {
        const cleanL = sanitizeLogi(draftPage.logi);
        if (cleanL) box.appendChild(appHooks.renderLogigramme(code, cleanL));
      } catch (_) {}
    }

    render();
    return {
      el: container,
      getLogi: () => draftPage.logi ? sanitizeLogi(draftPage.logi) : null
    };
  }

  function renderProtocolEditor(root, code, initialTab = "fiche") {
    const existing = (window.PISU_PAGES || {})[code];
    if (!existing) {
      root.appendChild(el("div", { class: "adm-carte" }, `<p>Protocole « ${esc(code)} » introuvable.</p><a class="b" href="#/admin">← Retour à le panneau</a>`));
      return;
    }

    const draft = clone(existing);
    let activeTab = ["fiche", "logi", "protocole"].includes(initialTab) ? initialTab : "fiche";

    const metaCard = el("section", { class: "adm-carte" });
    const hasOrig = !!ORIG_PAGES[code];
    metaCard.innerHTML = `<h2>Édition · <span class="code">${esc(code)}</span> <span class="non-valide-tag">${localRecords.has(code) ? "modifié, non validé SDIS" : "brouillon local"}</span></h2>`;

    const metaGrid = el("div", { class: "adm-grille-form" });
    const fTitre = el("div", { class: "adm-champ" }, `<label for="adm-ed-titre">Titre du protocole</label><input id="adm-ed-titre" type="text" maxlength="240">`);
    fTitre.querySelector("input").value = draft.titre || "";
    const fGroupe = el("div", { class: "adm-champ" }, `<label for="adm-ed-groupe">Public / rubrique</label><select id="adm-ed-groupe">${GROUPES.map(g => `<option value="${esc(g)}"${g === draft.groupe ? " selected" : ""}>${esc(g)}</option>`).join("")}</select>`);
    metaGrid.append(fTitre, fGroupe);
    metaCard.appendChild(metaGrid);

    const statusMsg = el("div", { class: "adm-msg", hidden: "" });
    const topActions = el("div", { class: "adm-actions" });
    const btnSave = el("button", { type: "button", class: "b adm-prim", "data-adm-save": "1" }, "Enregistrer hors ligne");
    const btnView = el("a", { class: "b", href: `#/p/${encodeURIComponent(code)}` }, "Voir le protocole");
    const btnHist = el("a", { class: "b", href: `#/admin/historique/${encodeURIComponent(code)}` }, "Historique");
    topActions.append(btnSave, btnView, btnHist);

    if (hasOrig && localRecords.has(code)) {
      const btnRev = el("button", { type: "button", class: "b adm-dan", "data-adm-revert": "1" }, "Retour à l'original SDIS");
      btnRev.onclick = async () => {
        if (!btnRev.dataset.c) {
          btnRev.dataset.c = "1";
          btnRev.textContent = "Confirmer le retour à l'original ?";
          return;
        }
        await revertToOriginal(code);
        appHooks?.toast?.(`${code} rétabli à l'original SDIS`);
        location.hash = `#/p/${encodeURIComponent(code)}`;
      };
      topActions.appendChild(btnRev);
    }
    topActions.appendChild(el("a", { class: "b", href: "#/admin" }, "← Panneau"));
    metaCard.append(statusMsg, topActions);
    root.appendChild(metaCard);

    // Onglets Fiche / Logigramme / Protocole
    const tabsBar = el("div", { class: "adm-tabs", role: "tablist", "aria-label": "Onglets du protocole à éditer" });
    const edFiche = buildRichEditor(draft.fiche || "", "Fiche");
    const edLogi = buildLogiEditor(draft, code);
    const edProto = buildRichEditor(draft.protocole || "", "Protocole");

    const panels = {
      fiche: el("div", { "data-panel": "fiche" }),
      logi: el("div", { "data-panel": "logi" }),
      protocole: el("div", { "data-panel": "protocole" })
    };
    panels.fiche.appendChild(edFiche.el);
    panels.logi.appendChild(edLogi.el);
    panels.protocole.appendChild(edProto.el);

    const switchTab = id => {
      activeTab = id;
      tabsBar.querySelectorAll(".adm-tab").forEach(b => b.setAttribute("aria-selected", String(b.dataset.tab === id)));
      for (const [k, pEl] of Object.entries(panels)) pEl.hidden = k !== id;
      btnView.setAttribute("href", `#/p/${encodeURIComponent(code)}/${id}`);
    };

    [["fiche", "1. Fiche"], ["logi", "2. Logigramme"], ["protocole", "3. Protocole"]].forEach(([id, lab]) => {
      const tb = el("button", { type: "button", class: "adm-tab", role: "tab", "data-tab": id, "aria-selected": String(id === activeTab) }, lab);
      tb.onclick = () => switchTab(id);
      tabsBar.appendChild(tb);
    });

    btnSave.onclick = async () => {
      statusMsg.hidden = true;
      try {
        draft.titre = fTitre.querySelector("input").value.trim();
        draft.groupe = fGroupe.querySelector("select").value;
        draft.fiche = edFiche.getHtml();
        draft.protocole = edProto.getHtml();
        draft.logi = edLogi.getLogi();
        await saveProtocol(draft, "modification", `Modification locale (${activeTab})`);
        invalidateAppCaches();
        const tagEl = metaCard.querySelector(".non-valide-tag");
        if (tagEl) tagEl.textContent = "modifié, non validé SDIS";
        statusMsg.className = "adm-msg ok";
        statusMsg.textContent = "Modifications enregistrées hors ligne dans IndexedDB.";
        statusMsg.hidden = false;
        appHooks?.toast?.(`${code} enregistré`);
      } catch (err) {
        statusMsg.className = "adm-msg err";
        statusMsg.textContent = err.message || String(err);
        statusMsg.hidden = false;
      }
    };

    root.append(tabsBar, panels.fiche, panels.logi, panels.protocole);
    switchTab(activeTab);
  }

  function renderPageAdmin(sub = "") {
    const app = document.getElementById("app");
    if (!app) return;
    document.title = "Mode admin · PISU 44";
    app.textContent = "";
    const wrap = el("div", { class: "contenu adm-wrap" });
    app.appendChild(wrap);

    ready.then(() => {
      wrap.textContent = "";
      if (!unlocked) {
        renderAuthGate(wrap, () => renderPageAdmin(sub));
        return;
      }
      const parts = sub.split("/").filter(Boolean).map(decodeURIComponent);
      if (parts[0] === "nouveau") renderCreateProtocol(wrap);
      else if (parts[0] === "donnees") renderExportImport(wrap);
      else if (parts[0] === "code") renderChangeCode(wrap);
      else if (parts[0] === "historique" && parts[1]) renderHistory(wrap, parts[1]);
      else if (parts[0] === "editer" && parts[1]) renderProtocolEditor(wrap, parts[1], parts[2]);
      else renderDashboard(wrap);
    });
  }

  window.PISU_ADMIN = {
    ready,
    isLocal: code => localRecords.has(code),
    isCreated: code => !!(localRecords.get(code)?.created),
    isUnlocked: () => unlocked,
    hasOriginal: code => !!ORIG_PAGES[code],
    sanitizeHtml,
    renderNotice,
    attachHiddenPlusTrigger,
    renderPageAdmin,
    syncTopAdminBar,
    registerApp: hooks => {
      appHooks = hooks;
      syncTopAdminBar();
    }
  };
})();
