/* PISU 44 — Mode d'édition locale (« admin »)
   Périmètre : uniquement pisu44 et pisu44new (jamais sdis44).
   Stockage : IndexedDB local en surcouche non destructive + export/import JSON + historique.
   Sécurité : code local dérivé par PBKDF2-HMAC-SHA-256 (jamais en clair, jamais dans le dépôt, jamais exporté). */
(() => {
  const APP = window.__PISU_APP;
  if (!APP) return;
  const { P, M, T, TECH, ORIG_P, ORIG_M, ORIG_TECH, MODIFIES, h, esc, toast } = APP;

  const DB_NOM = "pisu44-admin-v1";
  const DB_VER = 1;
  const SESSION_CLE = "pisu-admin-session-v1";
  let dbPromesse = null;
  let deverrouille = (() => { try { return sessionStorage.getItem(SESSION_CLE) === "1"; } catch (_) { return false; } })();
  let modeEditionPage = false;
  let noeudSelectionne = null;

  // ------------------------------------------------------------- Sanitization HTML stricte (anti-XSS à l'import JSON)
  const TAGS_SURS = new Set([
    "H1", "H2", "H3", "H4", "H5", "H6", "P", "DIV", "SPAN", "B", "STRONG", "I", "EM", "U",
    "SMALL", "SUP", "SUB", "BR", "UL", "OL", "LI", "TABLE", "THEAD", "TBODY", "TR", "TH", "TD",
    "FIGURE", "FIGCAPTION", "IMG", "DETAILS", "SUMMARY", "A"
  ]);
  const ATTRS_SURS = new Set(["class", "src", "alt", "href", "width", "height", "colspan", "rowspan", "data-m"]);
  function urlSure(val, estImg) {
    const s = String(val || "").trim();
    if (!s) return false;
    if (estImg && /^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(s)) return true;
    if (/^(https?:\/\/|#\/|[a-zA-Z0-9_./-]+)/.test(s) && !/^(javascript|vbscript|data):/i.test(s)) return true;
    return false;
  }
  function sanitiserHtml(html) {
    if (!html) return "";
    const doc = new DOMParser().parseFromString(String(html), "text/html");
    function nettoyer(parent) {
      for (const enf of [...parent.childNodes]) {
        if (enf.nodeType === 3) continue;
        if (enf.nodeType !== 1) { enf.remove(); continue; }
        if (!TAGS_SURS.has(enf.tagName)) {
          if (enf.tagName === "SCRIPT" || enf.tagName === "STYLE" || enf.tagName === "IFRAME" || enf.tagName === "OBJECT") {
            enf.remove();
          } else {
            nettoyer(enf);
            enf.replaceWith(...enf.childNodes);
          }
          continue;
        }
        for (const attr of [...enf.attributes]) {
          const nom = attr.name.toLowerCase();
          if (!ATTRS_SURS.has(nom)) { enf.removeAttribute(attr.name); continue; }
          if ((nom === "src" || nom === "href") && !urlSure(attr.value, nom === "src")) {
            enf.removeAttribute(attr.name);
          }
        }
        nettoyer(enf);
      }
    }
    nettoyer(doc.body);
    return doc.body.innerHTML;
  }

  function sanitiserDonnees(type, data) {
    const c = JSON.parse(JSON.stringify(data || {}));
    if (type === "p") {
      if (c.fiche != null) c.fiche = sanitiserHtml(c.fiche);
      if (c.protocole != null) c.protocole = sanitiserHtml(c.protocole);
      if (c.logi && Array.isArray(c.logi.nodes)) {
        c.logi.nodes = c.logi.nodes.map(n => ({
          ...n,
          id: String(n.id || "n1").replace(/[^a-zA-Z0-9_-]/g, ""),
          txt: String(n.txt || ""),
          html: sanitiserHtml(n.html || texteVersHtmlNoeud(n.txt || "", n.bold)),
          infoBulle: n.infoBulle ? String(n.infoBulle) : ""
        }));
      }
    } else if (type === "med") {
      if (c.fiche != null) c.fiche = sanitiserHtml(c.fiche);
    }
    return c;
  }

  function texteVersHtmlNoeud(txt, grasPremiere = false) {
    const lignes = String(txt || "").split("\n");
    return lignes.map((l, idx) => {
      let s = esc(l).replace(/\b(M(?:[1-9]|1\d|20))\b/g, '<sup class="m" data-m="$1">$1</sup>');
      if (grasPremiere && idx === 0 && s) s = `<b>${s}</b>`;
      return `<div>${s || "&nbsp;"}</div>`;
    }).join("");
  }

  // ------------------------------------------------------------- IndexedDB
  function ouvrirDB() {
    if (dbPromesse) return dbPromesse;
    dbPromesse = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NOM, DB_VER);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains("meta")) db.createObjectStore("meta", { keyPath: "cle" });
        if (!db.objectStoreNames.contains("overlays")) db.createObjectStore("overlays", { keyPath: "id" });
        if (!db.objectStoreNames.contains("historique")) db.createObjectStore("historique", { keyPath: "rev", autoIncrement: true });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return dbPromesse;
  }
  async function txReq(storeName, mode, fn) {
    const db = await ouvrirDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, mode);
      const st = tx.objectStore(storeName);
      let res;
      Promise.resolve(fn(st, tx)).then(v => { res = v; }).catch(reject);
      tx.oncomplete = () => resolve(res);
      tx.onerror = () => reject(tx.error);
    });
  }
  const reqP = r => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

  async function lireMeta(cle) {
    return txReq("meta", "readonly", st => reqP(st.get(cle)));
  }
  async function ecrireMeta(obj) {
    return txReq("meta", "readwrite", st => reqP(st.put(obj)));
  }
  async function lireOverlays() {
    return txReq("overlays", "readonly", st => reqP(st.getAll()));
  }
  async function lireHistorique() {
    const l = await txReq("historique", "readonly", st => reqP(st.getAll()));
    return (l || []).sort((a, b) => b.rev - a.rev);
  }
  async function noterHistorique(entree) {
    return txReq("historique", "readwrite", async st => {
      await reqP(st.add({ ...entree, date: new Date().toISOString() }));
      const tout = await reqP(st.getAllKeys());
      if (tout.length > 200) {
        for (const k of tout.slice(0, tout.length - 200)) await reqP(st.delete(k));
      }
    });
  }

  // ------------------------------------------------------------- Cryptographie du code local (PBKDF2-SHA-256)
  const b64 = buf => btoa(String.fromCharCode(...new Uint8Array(buf)));
  const deb64 = str => Uint8Array.from(atob(str), c => c.charCodeAt(0));

  async function deriverCode(code, selBytes, iterations = 120000) {
    const enc = new TextEncoder().encode(String(code));
    if (crypto?.subtle) {
      const cle = await crypto.subtle.importKey("raw", enc, "PBKDF2", false, ["deriveBits"]);
      const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: selBytes, iterations }, cle, 256);
      return b64(bits);
    }
    throw new Error("Web Crypto indisponible dans ce contexte.");
  }
  function egalTempsConstant(a, b) {
    if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
    let diff = 0;
    for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
    return diff === 0;
  }
  async function codeEstConfigure() {
    const auth = await lireMeta("auth");
    return !!(auth && auth.salt && auth.hash);
  }
  async function definirCodeSecret(nouveauCode) {
    if (!nouveauCode || String(nouveauCode).length < 4) throw new Error("Choisir un code d’au moins 4 caractères.");
    const sel = crypto.getRandomValues(new Uint8Array(16));
    const iterations = 120000;
    const hash = await deriverCode(nouveauCode, sel, iterations);
    await ecrireMeta({ cle: "auth", salt: b64(sel), hash, iterations, modifieLe: new Date().toISOString() });
    activerSession(true);
  }
  async function verifierCodeSecret(saisi) {
    const auth = await lireMeta("auth");
    if (!auth) return false;
    const calcule = await deriverCode(saisi, deb64(auth.salt), auth.iterations || 120000);
    const ok = egalTempsConstant(calcule, auth.hash);
    if (ok) activerSession(true);
    return ok;
  }
  function activerSession(on) {
    deverrouille = !!on;
    if (!on) modeEditionPage = false;
    try {
      if (on) sessionStorage.setItem(SESSION_CLE, "1");
      else sessionStorage.removeItem(SESSION_CLE);
    } catch (_) {}
  }

  // ------------------------------------------------------------- Application des surcouches et opérations CRUD
  async function synchroniserDepuisDB(rafraichirUI = true) {
    const liste = await lireOverlays();
    const propres = (liste || []).map(ov => ({ ...ov, data: sanitiserDonnees(ov.type, ov.data) }));
    APP.appliquerSurcouches(propres, rafraichirUI);
  }

  async function sauvegarderModification({ id, type, code, cree, data, resume }) {
    const existants = await lireOverlays();
    const avant = existants.find(x => x.id === id) || null;
    const propre = sanitiserDonnees(type, data);
    const nouvel = {
      id,
      type,
      code,
      cree: !!(cree ?? avant?.cree ?? !(type === "p" ? ORIG_P[code] : type === "med" ? ORIG_M[code] : ORIG_TECH.some(f => f.id === code))),
      data: propre,
      modifieLe: new Date().toISOString(),
      resume: resume || "Modification locale"
    };
    await txReq("overlays", "readwrite", st => reqP(st.put(nouvel)));
    await noterHistorique({
      id,
      action: avant ? "modification" : (nouvel.cree ? "creation" : "modification"),
      resume: nouvel.resume,
      avant,
      apres: nouvel
    });
    await synchroniserDepuisDB(true);
  }

  async function revenirALOriginal(id, resume = "Retour à l’original SDIS") {
    const existants = await lireOverlays();
    const avant = existants.find(x => x.id === id);
    if (!avant) return;
    await txReq("overlays", "readwrite", st => reqP(st.delete(id)));
    await noterHistorique({ id, action: "retour-original", resume, avant, apres: null });
    modeEditionPage = false;
    await synchroniserDepuisDB(false);
    if (avant.cree && decodeURIComponent(location.hash || "").startsWith(`#/p/${avant.code}`)) {
      location.hash = "#/";
    } else {
      APP.rafraichir();
    }
  }

  async function toutRevenirALOriginal(effacerCode = false) {
    const existants = await lireOverlays();
    await txReq("overlays", "readwrite", st => reqP(st.clear()));
    if (effacerCode) {
      await txReq("meta", "readwrite", st => reqP(st.delete("auth")));
      activerSession(false);
    } else if (existants.length) {
      await noterHistorique({ id: "*", action: "retour-global", resume: "Retour global à l’original SDIS", avant: existants, apres: null });
    }
    modeEditionPage = false;
    await synchroniserDepuisDB(true);
  }

  async function restaurerRevision(revObj) {
    if (!revObj) return;
    if (revObj.id === "*" && Array.isArray(revObj.avant)) {
      await txReq("overlays", "readwrite", async st => {
        await reqP(st.clear());
        for (const it of revObj.avant) await reqP(st.put(it));
      });
    } else {
      const cible = revObj.apres;
      if (cible) {
        await txReq("overlays", "readwrite", st => reqP(st.put(cible)));
      } else {
        await txReq("overlays", "readwrite", st => reqP(st.delete(revObj.id)));
      }
    }
    await noterHistorique({ id: revObj.id, action: "restauration", resume: `Restauration révision #${revObj.rev}`, avant: null, apres: revObj.apres || null });
    await synchroniserDepuisDB(true);
  }

  // ------------------------------------------------------------- Export / Import JSON
  async function genererPayloadExport() {
    const liste = await lireOverlays();
    return {
      format: "pisu44-modifications",
      version: 1,
      exporte_le: new Date().toISOString(),
      avertissement: "Modifications locales non validées par le SDIS 44. Aucune donnée d’authentification incluse.",
      modifications: liste
    };
  }
  async function telechargerExportJson() {
    const payload = await genererPayloadExport();
    const json = JSON.stringify(payload, null, 2);
    const blob = new Blob([json], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `pisu44-modifications-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
    return json;
  }
  async function importerPayloadJson(texte, remplacerTout = false) {
    const obj = JSON.parse(texte);
    if (!obj || obj.format !== "pisu44-modifications" || !Array.isArray(obj.modifications)) {
      throw new Error("Format JSON invalide (attendu : pisu44-modifications).");
    }
    const valides = obj.modifications.map(ov => {
      if (!ov || !ov.id || !ov.type || !ov.code || !ov.data) throw new Error("Entrée de modification incomplète.");
      if (!["p", "med", "t"].includes(ov.type)) throw new Error(`Type inconnu : ${ov.type}`);
      const codeNet = String(ov.code).replace(/[^a-zA-Z0-9_-]/g, "");
      if (!codeNet) throw new Error("Code invalide.");
      return {
        id: `${ov.type}/${codeNet}`,
        type: ov.type,
        code: codeNet,
        cree: !!ov.cree,
        data: sanitiserDonnees(ov.type, ov.data),
        modifieLe: ov.modifieLe || new Date().toISOString(),
        resume: ov.resume || "Import JSON"
      };
    });
    const avant = await lireOverlays();
    await txReq("overlays", "readwrite", async st => {
      if (remplacerTout) await reqP(st.clear());
      for (const v of valides) await reqP(st.put(v));
    });
    await noterHistorique({
      id: "*",
      action: "import-json",
      resume: `Import JSON (${valides.length} élément${valides.length > 1 ? "s" : ""})`,
      avant,
      apres: valides
    });
    await synchroniserDepuisDB(true);
    return valides.length;
  }

  // ------------------------------------------------------------- Convertisseur HTML <-> Blocs structurés (éditeur visuel de page/fiche)
  function parserHtmlEnBlocs(html) {
    const doc = new DOMParser().parseFromString(html || "", "text/html");
    const blocs = [];
    for (const el of [...doc.body.children]) {
      const tag = el.tagName;
      if (tag === "H2" || tag === "H3" || tag === "H4") {
        blocs.push({ type: "titre", niveau: tag.toLowerCase(), texte: el.textContent.trim() });
      } else if (tag === "UL" || tag === "OL") {
        blocs.push({
          type: "liste",
          ordonnee: tag === "OL",
          lignes: [...el.querySelectorAll(":scope > li")].map(li => li.textContent.trim()).filter(Boolean)
        });
      } else if (tag === "TABLE") {
        const entetes = [...el.querySelectorAll("thead tr th, thead tr td")].map(c => c.textContent.trim());
        const rows = [...el.querySelectorAll("tbody tr")];
        const toutes = (rows.length ? rows : [...el.querySelectorAll("tr")]).map(tr => [...tr.cells].map(c => c.textContent.trim()));
        const aEntete = entetes.length > 0 || (el.querySelector("tr th") != null);
        const grille = entetes.length ? [entetes, ...toutes] : (toutes.length ? toutes : [["Colonne 1", "Colonne 2"], ["Valeur 1", "Valeur 2"]]);
        blocs.push({ type: "tableau", entete: aEntete, grille });
      } else if (tag === "FIGURE" || (tag === "P" && el.querySelector("img") && !el.textContent.trim())) {
        const im = el.querySelector("img");
        blocs.push({
          type: "image",
          src: im?.getAttribute("src") || "images/logo_sdis44.png",
          alt: im?.getAttribute("alt") || "",
          legende: el.querySelector("figcaption")?.textContent.trim() || ""
        });
      } else {
        let style = "normal";
        if (el.classList.contains("callout")) {
          if (el.classList.contains("warning")) style = "warning";
          else if (el.classList.contains("info")) style = "info";
          else if (el.classList.contains("success")) style = "success";
          else if (el.classList.contains("danger")) style = "danger";
        }
        blocs.push({ type: "texte", style, texte: el.textContent.trim() });
      }
    }
    if (!blocs.length && (html || "").trim()) {
      blocs.push({ type: "texte", style: "normal", texte: doc.body.textContent.trim() });
    }
    return blocs;
  }

  function blocsVersHtml(blocs) {
    return blocs.map(b => {
      if (b.type === "titre") {
        const niv = ["h2", "h3", "h4"].includes(b.niveau) ? b.niveau : "h3";
        return `<${niv}><strong>${esc(b.texte || "")}</strong></${niv}>`;
      }
      if (b.type === "liste") {
        const tag = b.ordonnee ? "ol" : "ul";
        const items = (b.lignes || []).map(l => l.trim()).filter(Boolean).map(l => `<li>${esc(l)}</li>`).join("");
        return `<${tag}>${items || "<li>Élément</li>"}</${tag}>`;
      }
      if (b.type === "tableau") {
        const g = b.grille && b.grille.length ? b.grille : [["Colonne 1", "Colonne 2"]];
        if (b.entete && g.length >= 1) {
          const head = `<thead><tr>${g[0].map(c => `<th>${esc(c)}</th>`).join("")}</tr></thead>`;
          const body = `<tbody>${g.slice(1).map(r => `<tr>${r.map(c => `<td>${esc(c)}</td>`).join("")}</tr>`).join("")}</tbody>`;
          return `<table>${head}${body}</table>`;
        }
        return `<table><tbody>${g.map(r => `<tr>${r.map(c => `<td>${esc(c)}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
      }
      if (b.type === "image") {
        const src = urlSure(b.src, true) ? b.src : "images/logo_sdis44.png";
        const fig = `<img src="${esc(src)}" alt="${esc(b.alt || b.legende || "Illustration")}">`;
        return `<figure>${fig}${b.legende ? `<figcaption>${esc(b.legende)}</figcaption>` : ""}</figure>`;
      }
      const cls = b.style && b.style !== "normal" ? ` class="callout ${esc(b.style)}"` : "";
      return `<p${cls}>${esc(b.texte || "").replace(/\n/g, "<br>")}</p>`;
    }).join("\n");
  }

  // ------------------------------------------------------------- Opérations graphe du logigramme (ajouter, déplacer, relier, supprimer)
  const PRESETS_COULEURS = [
    { id: "defaut", nom: "Par défaut", fill: null, stroke: null, color: null },
    { id: "rouge", nom: "Rouge départ", fill: "#b71c1c", stroke: "#760000", color: "#ffffff" },
    { id: "jaune", nom: "Jaune médicament", fill: "#fff2cc", stroke: "#d6b656", color: "#1f2328" },
    { id: "rose", nom: "Rose alerte", fill: "#f8cecc", stroke: "#b85450", color: "#1f2328" },
    { id: "bleu", nom: "Bleu appel / fin", fill: "#dae8fc", stroke: "#6c8ebf", color: "#1f2328" },
    { id: "vert", nom: "Vert validation", fill: "#d5e8d4", stroke: "#82b366", color: "#1f2328" },
    { id: "violet", nom: "Violet mémo", fill: "#e1d5e7", stroke: "#9673a6", color: "#1f2328" },
    { id: "gris", nom: "Gris neutre", fill: "#f5f5f5", stroke: "#666666", color: "#1f2328" }
  ];

  const TYPES_NOEUDS = [
    ["titre", "Départ", "Titre / situation de départ"],
    ["action", "Action", "Réaliser le geste ou la surveillance"],
    ["question", "Décision oui/non", "Critère présent ?"],
    ["widget", "Widget / Info-bulle", "Point de vigilance ou aide-mémoire"],
    ["appel", "Appel 15", "15"],
    ["medicament", "Lien fiche médicament", "Administrer le traitement"],
    ["renvoi", "Renvoi protocole", "Appliquer PISU 1A"],
    ["fin", "Fin / Orientation", "Surveillance et transport médicalisé"],
    ["orientation", "Orientation", "Orientation / bilan"]
  ];

  function assurerLogi(p) {
    if (!p.logi || !Array.isArray(p.logi.nodes)) {
      p.logi = {
        box: [0, 0, 700, 800],
        start: "depart",
        nodes: [{
          id: "depart", k: "titre", txt: p.titre || "Départ du protocole",
          html: texteVersHtmlNoeud(p.titre || "Départ du protocole", true),
          bold: true, rounded: true, dashed: false, meds: [], liensProtos: [], infoBulle: ""
        }],
        edges: [],
        icons: [],
        notes: []
      };
    }
    p.logi.edges ||= [];
    p.logi.notes ||= [];
    return p.logi;
  }

  function idUnique(L, prefix = "n") {
    let i = L.nodes.length + 1;
    while (L.nodes.some(n => n.id === `${prefix}${i}`)) i++;
    return `${prefix}${i}`;
  }

  function creerNoeudObjet(L, type, apresId = null) {
    const meta = TYPES_NOEUDS.find(t => t[0] === type) || TYPES_NOEUDS[1];
    const id = idUnique(L, type === "question" ? "dec" : type === "appel" ? "app" : type === "fin" ? "fin" : "etape");
    const n = {
      id,
      k: type,
      txt: meta[2],
      html: texteVersHtmlNoeud(meta[2], type === "titre" || type === "medicament"),
      bold: type === "titre",
      rounded: type === "titre" || type === "appel" || type === "fin",
      dashed: false,
      meds: type === "medicament" ? ["M17"] : [],
      liensProtos: type === "renvoi" ? ["1A"] : [],
      infoBulle: type === "widget" ? "Précision locale (modifié, non validé SDIS)." : "",
      stylePerso: false,
      fill: null,
      stroke: null,
      color: null
    };
    L.nodes.push(n);
    if (!L.start || L.nodes.length === 1) L.start = id;
    if (apresId && apresId !== id) {
      const sortants = L.edges.filter(e => e.s === apresId);
      if (sortants.length === 1 && !sortants[0].label) {
        const ancienneCible = sortants[0].t;
        sortants[0].t = id;
        L.edges.push({ id: `e_${id}_${ancienneCible}`, s: id, t: ancienneCible, label: "" });
      } else {
        L.edges.push({ id: `e_${apresId}_${id}`, s: apresId, t: id, label: "" });
      }
    }
    if (type === "question") {
      const idOui = idUnique(L, "oui");
      L.nodes.push({
        id: idOui, k: "action", txt: "Conduite si OUI",
        html: texteVersHtmlNoeud("Conduite si OUI", false),
        bold: false, rounded: false, dashed: false, meds: [], liensProtos: [], infoBulle: ""
      });
      const idNon = idUnique(L, "non");
      L.nodes.push({
        id: idNon, k: "action", txt: "Conduite si NON",
        html: texteVersHtmlNoeud("Conduite si NON", false),
        bold: false, rounded: false, dashed: false, meds: [], liensProtos: [], infoBulle: ""
      });
      L.edges.push({ id: `e_${id}_${idOui}`, s: id, t: idOui, label: "OUI" });
      L.edges.push({ id: `e_${id}_${idNon}`, s: id, t: idNon, label: "NON" });
    }
    return n;
  }

  function deplacerNoeud(L, id, sens) {
    // sens = -1 (monter) ou +1 (descendre) : permute dans une chaîne linéaire ET dans la liste des nœuds
    const idx = L.nodes.findIndex(n => n.id === id);
    if (idx < 0) return;
    if (sens < 0) {
      const entrants = L.edges.filter(e => e.t === id);
      if (entrants.length === 1) {
        const predId = entrants[0].s;
        const sortantsPred = L.edges.filter(e => e.s === predId);
        const sortantsMoi = L.edges.filter(e => e.s === id);
        if (sortantsPred.length === 1 && sortantsMoi.length <= 1) {
          const suiteId = sortantsMoi[0]?.t || null;
          // X -> predId -> id -> suiteId  ===>  X -> id -> predId -> suiteId
          L.edges.filter(e => e.t === predId).forEach(e => { e.t = id; });
          entrants[0].s = id;
          entrants[0].t = predId;
          if (sortantsMoi[0]) {
            sortantsMoi[0].s = predId;
            sortantsMoi[0].t = suiteId;
          }
          if (L.start === predId) L.start = id;
        }
      }
      if (idx > 0) [L.nodes[idx - 1], L.nodes[idx]] = [L.nodes[idx], L.nodes[idx - 1]];
    } else {
      const sortants = L.edges.filter(e => e.s === id);
      if (sortants.length === 1) {
        const succId = sortants[0].t;
        return deplacerNoeud(L, succId, -1);
      }
      if (idx < L.nodes.length - 1) [L.nodes[idx], L.nodes[idx + 1]] = [L.nodes[idx + 1], L.nodes[idx]];
    }
  }

  function supprimerNoeud(L, id) {
    const entrants = L.edges.filter(e => e.t === id);
    const sortants = L.edges.filter(e => e.s === id);
    const ciblePont = sortants[0]?.t && sortants[0].t !== id ? sortants[0].t : null;
    if (ciblePont && entrants.length) {
      entrants.forEach(e => {
        if (!L.edges.some(x => x.s === e.s && x.t === ciblePont)) e.t = ciblePont;
      });
    }
    L.edges = L.edges.filter(e => e.s !== id && e.t !== id);
    L.nodes = L.nodes.filter(n => n.id !== id);
    L.notes = (L.notes || []).filter(nid => nid !== id);
    if (L.start === id) L.start = ciblePont || L.nodes[0]?.id || "";
  }

  // ------------------------------------------------------------- Rendu de l'éditeur en page (Protocole / Médicament)
  function ouvrirEditeurPage(conteneur, type, code, ongletInitial) {
    const idComplet = `${type}/${code}`;
    const brouillon = JSON.parse(JSON.stringify(type === "p" ? P[code] : M[code]));
    let sectionActive = type === "med" ? "fiche" : (ongletInitial && ["fiche", "logi", "protocole"].includes(ongletInitial) ? ongletInitial : (brouillon.logi ? "logi" : "fiche"));

    const boite = h("section", { class: "adm-editeur", "aria-label": "Éditeur local" });
    let allerAuNoeud = null;

    function rendreBrouillon() {
      boite.innerHTML = "";
      const entete = h("div", { class: "adm-item-tete" });
      entete.appendChild(h("div", { class: "adm-item-titre" }, `✎ Édition locale · ${esc(code)} <span class="adm-marqueur">modifié, non validé SDIS</span>`));
      const actionsHaut = h("div", { class: "adm-item-outils" });
      const bSauver = h("button", { type: "button", class: "adm-btn primaire" }, "Enregistrer");
      const bSauverVoir = h("button", { type: "button", class: "adm-btn" }, "Enregistrer et voir la page");
      const bFermer = h("button", { type: "button", class: "adm-btn" }, "Fermer");
      bFermer.onclick = () => { modeEditionPage = false; APP.rafraichir(); };
      actionsHaut.append(bSauver, bSauverVoir, bFermer);
      entete.appendChild(actionsHaut);
      boite.appendChild(entete);

      if (type === "p") {
        // Métadonnées du protocole + activation des onglets
        const metaGrid = h("div", { class: "adm-grille" });
        const chTitre = h("div", { class: "adm-champ" }, `<label for="adm-p-titre">Titre du protocole</label><input id="adm-p-titre" type="text" value="${esc(brouillon.titre || "")}">`);
        chTitre.querySelector("input").oninput = e => { brouillon.titre = e.target.value; };
        const chGroupe = h("div", { class: "adm-champ" }, `<label for="adm-p-groupe">Public / Rubrique</label><select id="adm-p-groupe">
          ${["Adulte et enfant ≥ 15 ans", "Enfant < 15 ans", "Actes de télémédecine", "Soutien sanitaire opérationnel", "Généralités et annexes"]
            .map(g => `<option value="${esc(g)}"${brouillon.groupe === g ? " selected" : ""}>${esc(g)}</option>`).join("")}
        </select>`);
        chGroupe.querySelector("select").onchange = e => { brouillon.groupe = e.target.value; };
        metaGrid.append(chTitre, chGroupe);
        boite.appendChild(metaGrid);

        // Activation des 3 onglets Fiche / Logigramme / Protocole
        const ongletsDispo = h("div", { class: "adm-champ" }, `<span class="adm-label">Onglets activés sur ce protocole</span>`);
        const checks = h("div", { class: "adm-checks" });
        [
          ["fiche", "Fiche", () => !!brouillon.fiche, on => { brouillon.fiche = on ? (brouillon.fiche || "<h3><strong>ACTES SECOURISTES</strong></h3><p class=\"callout warning\">À compléter</p>") : ""; }],
          ["logi", "Logigramme", () => !!(brouillon.logi && brouillon.logi.nodes?.length), on => { if (on) assurerLogi(brouillon); else brouillon.logi = null; }],
          ["protocole", "Protocole", () => !!brouillon.protocole, on => { brouillon.protocole = on ? (brouillon.protocole || "<h3><strong>CONDUITE À TENIR</strong></h3><p>À compléter</p>") : ""; }]
        ].forEach(([cle, lab, lire, ecrire]) => {
          const lbl = h("label", { class: "adm-check" }, `<input type="checkbox"${lire() ? " checked" : ""}><span>${lab}</span>`);
          lbl.querySelector("input").onchange = e => {
            ecrire(e.target.checked);
            if (!e.target.checked && sectionActive === cle) sectionActive = brouillon.fiche ? "fiche" : brouillon.logi ? "logi" : "protocole";
            rendreBrouillon();
          };
          checks.appendChild(lbl);
        });
        ongletsDispo.appendChild(checks);
        boite.appendChild(ongletsDispo);

        // Sélecteur de la partie en cours d'édition
        const barreSec = h("div", { class: "adm-actions" });
        [["fiche", "Éditer l’onglet Fiche", !!brouillon.fiche], ["logi", "Éditer le Logigramme", !!(brouillon.logi && brouillon.logi.nodes?.length)], ["protocole", "Éditer l’onglet Protocole", !!brouillon.protocole]]
          .filter(([, , ok]) => ok)
          .forEach(([cle, lab]) => {
            const b = h("button", { type: "button", class: "adm-btn" + (sectionActive === cle ? " primaire" : "") }, lab);
            b.onclick = () => { sectionActive = cle; rendreBrouillon(); };
            barreSec.appendChild(b);
          });
        boite.appendChild(barreSec);
      } else {
        const metaGrid = h("div", { class: "adm-grille" });
        const chDci = h("div", { class: "adm-champ" }, `<label for="adm-m-dci">DCI</label><input id="adm-m-dci" type="text" value="${esc(brouillon.dci || "")}">`);
        chDci.querySelector("input").oninput = e => { brouillon.dci = e.target.value; };
        const chSpe = h("div", { class: "adm-champ" }, `<label for="adm-m-spe">Spécialité</label><input id="adm-m-spe" type="text" value="${esc(brouillon.spe || "")}">`);
        chSpe.querySelector("input").oninput = e => { brouillon.spe = e.target.value; };
        metaGrid.append(chDci, chSpe);
        boite.appendChild(metaGrid);
      }

      // Corps de l'éditeur selon la section choisie
      if (type === "p" && sectionActive === "logi" && brouillon.logi) {
        rendreEditeurLogi(boite, brouillon, rendreBrouillon);
      } else {
        const champHtml = type === "med" ? "fiche" : sectionActive;
        if (brouillon[champHtml] != null && brouillon[champHtml] !== "" || type === "med") {
          rendreEditeurBlocs(boite, brouillon, champHtml, rendreBrouillon);
        }
      }

      const actionSauver = async fermerApres => {
        if (fermerApres) modeEditionPage = false;
        await sauvegarderModification({
          id: idComplet,
          type,
          code,
          data: brouillon,
          resume: `Édition ${type === "p" ? sectionActive : "fiche"} de ${code}`
        });
      };
      bSauver.onclick = () => actionSauver(false);
      bSauverVoir.onclick = () => actionSauver(true);
    }

    allerAuNoeud = nid => {
      sectionActive = "logi";
      noeudSelectionne = nid;
      rendreBrouillon();
      setTimeout(() => boite.querySelector(`[data-ed-nid="${nid}"]`)?.scrollIntoView({ block: "center" }), 20);
    };
    rendreBrouillon();
    conteneur.prepend(boite);
    return allerAuNoeud;
  }

  // ------------------------------------------------------------- Éditeur de logigramme complet
  function rendreEditeurLogi(parent, brouillon, rafraichirEditeur) {
    const L = assurerLogi(brouillon);
    if (!noeudSelectionne || !L.nodes.some(n => n.id === noeudSelectionne)) {
      noeudSelectionne = L.start || L.nodes[0]?.id || null;
    }
    const zone = h("div", { style: "margin-top:10px" });
    zone.appendChild(h("h3", {}, "Ajouter un nœud au logigramme"));
    const palette = h("div", { class: "adm-palette" });
    TYPES_NOEUDS.slice(0, 8).forEach(([k, nom]) => {
      const b = h("button", { type: "button", class: "adm-btn petit-btn" }, `+ ${nom}`);
      b.onclick = () => {
        const cree = creerNoeudObjet(L, k, noeudSelectionne);
        noeudSelectionne = cree.id;
        rafraichirEditeur();
      };
      palette.appendChild(b);
    });
    zone.appendChild(palette);

    // Sélecteur rapide du nœud à modifier + liste ordonnée avec déplacement / suppression
    zone.appendChild(h("h3", {}, `Nœuds du logigramme (${L.nodes.length})`));
    L.nodes.forEach((n, idx) => {
      const estSel = n.id === noeudSelectionne;
      const estDepart = L.start === n.id;
      const carte = h("div", { class: "adm-noeud-item" + (estSel ? " selectionne" : ""), "data-ed-nid": n.id });
      const tete = h("div", { class: "adm-item-tete" });
      const typeNom = (TYPES_NOEUDS.find(t => t[0] === n.k) || [n.k, n.k])[1];
      const apercu = (n.txt || "").split("\n")[0].slice(0, 55) || n.id;
      tete.appendChild(h("div", { class: "adm-item-titre" }, `${estDepart ? "★ " : ""}[${esc(typeNom)}] ${esc(apercu)} <small>(${esc(n.id)})</small>`));

      const outils = h("div", { class: "adm-item-outils" });
      const bEd = h("button", { type: "button", class: "adm-btn petit-btn" + (estSel ? " primaire" : ""), "aria-label": `Modifier ${n.id}` }, estSel ? "Ouvert" : "✎ Modifier");
      bEd.onclick = () => { noeudSelectionne = estSel ? null : n.id; rafraichirEditeur(); };
      const bHaut = h("button", { type: "button", class: "adm-btn petit-btn", "aria-label": `Monter ${n.id}` }, "↑");
      bHaut.disabled = idx === 0 && L.start === n.id;
      bHaut.onclick = () => { deplacerNoeud(L, n.id, -1); rafraichirEditeur(); };
      const bBas = h("button", { type: "button", class: "adm-btn petit-btn", "aria-label": `Descendre ${n.id}` }, "↓");
      bBas.onclick = () => { deplacerNoeud(L, n.id, 1); rafraichirEditeur(); };
      const bSup = h("button", { type: "button", class: "adm-btn petit-btn danger", "aria-label": `Supprimer ${n.id}` }, "🗑");
      bSup.disabled = L.nodes.length <= 1;
      bSup.onclick = () => {
        supprimerNoeud(L, n.id);
        if (noeudSelectionne === n.id) noeudSelectionne = L.start || L.nodes[0]?.id || null;
        rafraichirEditeur();
      };
      outils.append(bEd, bHaut, bBas, bSup);
      tete.appendChild(outils);
      carte.appendChild(tete);

      if (estSel) {
        // Formulaire détaillé du nœud sélectionné
        const g1 = h("div", { class: "adm-grille" });
        const chType = h("div", { class: "adm-champ" }, `<label>Type de nœud</label><select>${TYPES_NOEUDS.map(([tk, tl]) => `<option value="${tk}"${n.k === tk ? " selected" : ""}>${esc(tl)}</option>`).join("")}</select>`);
        chType.querySelector("select").onchange = e => {
          n.k = e.target.value;
          if (n.k === "appel" && !n.txt.trim()) n.txt = "15";
          n.html = texteVersHtmlNoeud(n.txt, n.bold);
          rafraichirEditeur();
        };
        const chDepart = h("div", { class: "adm-champ" }, `<span class="adm-label">Position et options</span>`);
        const chkWrap = h("div", { class: "adm-checks" });
        if (!estDepart) {
          const bDep = h("button", { type: "button", class: "adm-btn petit-btn" }, "★ Définir comme départ");
          bDep.onclick = () => { L.start = n.id; rafraichirEditeur(); };
          chkWrap.appendChild(bDep);
        }
        const chkNote = h("label", { class: "adm-check" }, `<input type="checkbox"${(L.notes || []).includes(n.id) ? " checked" : ""}><span>Note de bas de page</span>`);
        chkNote.querySelector("input").onchange = e => {
          L.notes = (L.notes || []).filter(x => x !== n.id);
          if (e.target.checked) L.notes.push(n.id);
        };
        chkWrap.appendChild(chkNote);
        chDepart.appendChild(chkWrap);
        g1.append(chType, chDepart);
        carte.appendChild(g1);

        // Texte du nœud
        const chTxt = h("div", { class: "adm-champ" }, `<label>Texte du nœud (taper « 15 » sur un Appel 15 affiche le pictogramme CRRA 15)</label><textarea>${esc(n.txt || "")}</textarea>`);
        chTxt.querySelector("textarea").oninput = e => {
          n.txt = e.target.value;
          n.html = texteVersHtmlNoeud(n.txt, n.bold || n.k === "titre");
        };
        carte.appendChild(chTxt);

        // Widget / Info-bulle attachée au nœud
        const chBulle = h("div", { class: "adm-champ" }, `<label>Widget / Info-bulle dépliable (icône « i » sur le nœud)</label><textarea placeholder="Rappel clinique, matériel, surveillance…">${esc(n.infoBulle || "")}</textarea>`);
        chBulle.querySelector("textarea").oninput = e => { n.infoBulle = e.target.value; };
        carte.appendChild(chBulle);

        // Couleur et apparence
        const chCoul = h("div", { class: "adm-champ" }, `<span class="adm-label">Couleur et bordure</span>`);
        const pastilles = h("div", { class: "adm-pastilles" });
        PRESETS_COULEURS.forEach(pr => {
          const actif = (!n.stylePerso && pr.id === "defaut") || (n.stylePerso && n.fill === pr.fill && pr.id !== "defaut");
          const bt = h("button", {
            type: "button",
            class: "adm-pastille-coul",
            "aria-pressed": String(actif),
            style: pr.fill ? `background:${pr.fill};border-color:${pr.stroke};color:${pr.color}` : ""
          }, pr.nom);
          bt.onclick = () => {
            if (pr.id === "defaut") {
              n.stylePerso = false; n.fill = null; n.stroke = null; n.color = null;
            } else {
              n.stylePerso = true; n.fill = pr.fill; n.stroke = pr.stroke; n.color = pr.color;
            }
            rafraichirEditeur();
          };
          pastilles.appendChild(bt);
        });
        chCoul.appendChild(pastilles);

        const coulPersoLigne = h("div", { class: "adm-checks" });
        const inpBg = h("label", { class: "adm-check" }, `<span>Fond</span><input type="color" value="${esc(n.fill || "#fff2cc")}">`);
        inpBg.querySelector("input").oninput = e => { n.stylePerso = true; n.fill = e.target.value; n.stroke ||= "#666666"; n.color ||= "#1f2328"; };
        const inpBd = h("label", { class: "adm-check" }, `<span>Bord</span><input type="color" value="${esc(n.stroke || "#d6b656")}">`);
        inpBd.querySelector("input").oninput = e => { n.stylePerso = true; n.stroke = e.target.value; n.fill ||= "#ffffff"; };
        const chkRond = h("label", { class: "adm-check" }, `<input type="checkbox"${n.rounded ? " checked" : ""}><span>Arrondi</span>`);
        chkRond.querySelector("input").onchange = e => { n.stylePerso = true; n.rounded = e.target.checked; };
        const chkPoint = h("label", { class: "adm-check" }, `<input type="checkbox"${n.dashed ? " checked" : ""}><span>Pointillé</span>`);
        chkPoint.querySelector("input").onchange = e => { n.stylePerso = true; n.dashed = e.target.checked; };
        coulPersoLigne.append(inpBg, inpBd, chkRond, chkPoint);
        chCoul.appendChild(coulPersoLigne);
        carte.appendChild(chCoul);

        // Liens vers fiches médicament et protocoles
        const gLiens = h("div", { class: "adm-grille" });
        const chMeds = h("div", { class: "adm-champ" }, `<label>Liens vers fiches médicament (codes séparés par virgule, ex. M17, M19)</label><input type="text" value="${esc((n.meds || []).join(", "))}" placeholder="ex. M3, M17">`);
        const selMedAjout = h("select", { style: "margin-top:4px" }, `<option value="">+ Choisir une fiche médicament…</option>${Object.values(M).map(m => `<option value="${m.code}">${m.code} · ${esc(m.dci)} (${esc(m.spe)})</option>`).join("")}`);
        chMeds.appendChild(selMedAjout);
        const majMedsDepuisTexte = val => {
          n.meds = [...new Set(val.split(/[\s,;]+/).map(s => s.trim().toUpperCase()).filter(c => M[c]))];
        };
        chMeds.querySelector("input").oninput = e => majMedsDepuisTexte(e.target.value);
        selMedAjout.onchange = e => {
          if (!e.target.value) return;
          n.meds = [...new Set([...(n.meds || []), e.target.value])];
          chMeds.querySelector("input").value = n.meds.join(", ");
          e.target.value = "";
        };

        const chProtos = h("div", { class: "adm-champ" }, `<label>Renvois vers d’autres protocoles (ex. 1A, 2E)</label><input type="text" value="${esc((n.liensProtos || []).join(", "))}" placeholder="ex. 1A">`);
        const selProtoAjout = h("select", { style: "margin-top:4px" }, `<option value="">+ Choisir un protocole…</option>${Object.keys(P).filter(c => c !== brouillon.code).map(c => `<option value="${esc(c)}">${esc(c)} · ${esc(P[c].titre.slice(0, 45))}</option>`).join("")}`);
        chProtos.appendChild(selProtoAjout);
        chProtos.querySelector("input").oninput = e => {
          n.liensProtos = [...new Set(e.target.value.split(/[\s,;]+/).map(s => s.trim()).filter(c => P[c]))];
        };
        selProtoAjout.onchange = e => {
          if (!e.target.value) return;
          n.liensProtos = [...new Set([...(n.liensProtos || []), e.target.value])];
          chProtos.querySelector("input").value = n.liensProtos.join(", ");
          e.target.value = "";
        };
        gLiens.append(chMeds, chProtos);
        carte.appendChild(gLiens);

        // Flèches / Liens sortants (Décisions OUI/NON, enchaînements)
        const chEdges = h("div", { class: "adm-champ" }, `<span class="adm-label">Flèches sortantes / Décisions depuis ce nœud</span>`);
        const sortants = L.edges.filter(e => e.s === n.id);
        sortants.forEach((ed, ei) => {
          const lig = h("div", { class: "adm-lien-ligne" });
          const inpLab = h("input", { type: "text", value: ed.label || "", placeholder: "Étiquette (ex. OUI, NON, vide)" });
          inpLab.oninput = ev => { ed.label = ev.target.value; };
          const selCible = h("select", {}, L.nodes.filter(x => x.id !== n.id).map(x => `<option value="${esc(x.id)}"${ed.t === x.id ? " selected" : ""}>→ ${esc((x.txt || x.id).split("\n")[0].slice(0, 42))} (${esc(x.id)})</option>`).join(""));
          selCible.onchange = ev => { ed.t = ev.target.value; };
          const bG = h("button", { type: "button", class: "adm-btn petit-btn", title: "Monter cette branche" }, "◀");
          bG.disabled = ei === 0;
          bG.onclick = () => {
            const i1 = L.edges.indexOf(sortants[ei - 1]), i2 = L.edges.indexOf(ed);
            [L.edges[i1], L.edges[i2]] = [L.edges[i2], L.edges[i1]];
            rafraichirEditeur();
          };
          const bSupL = h("button", { type: "button", class: "adm-btn petit-btn danger", "aria-label": "Supprimer ce lien" }, "✕");
          bSupL.onclick = () => { L.edges = L.edges.filter(x => x !== ed); rafraichirEditeur(); };
          lig.append(inpLab, selCible, bG, bSupL);
          chEdges.appendChild(lig);
        });

        const autresNoeuds = L.nodes.filter(x => x.id !== n.id);
        const barreAjoutLien = h("div", { class: "adm-actions" });
        if (autresNoeuds.length) {
          const bRelier = h("button", { type: "button", class: "adm-btn petit-btn" }, "+ Relier vers un nœud existant");
          bRelier.onclick = () => {
            const defCible = autresNoeuds.find(x => !sortants.some(e => e.t === x.id)) || autresNoeuds[0];
            L.edges.push({ id: `e_${n.id}_${defCible.id}_${Date.now()}`, s: n.id, t: defCible.id, label: n.k === "question" ? (sortants.length === 0 ? "OUI" : "NON") : "" });
            rafraichirEditeur();
          };
          barreAjoutLien.appendChild(bRelier);
        }
        const bCreerSuite = h("button", { type: "button", class: "adm-btn petit-btn" }, "+ Créer et relier une étape suivante");
        bCreerSuite.onclick = () => {
          const idSuiv = idUnique(L, "etape");
          L.nodes.push({
            id: idSuiv, k: "action", txt: "Étape suivante",
            html: texteVersHtmlNoeud("Étape suivante", false),
            bold: false, rounded: false, dashed: false, meds: [], liensProtos: [], infoBulle: ""
          });
          L.edges.push({ id: `e_${n.id}_${idSuiv}`, s: n.id, t: idSuiv, label: n.k === "question" ? (sortants.length === 0 ? "OUI" : "NON") : "" });
          noeudSelectionne = idSuiv;
          rafraichirEditeur();
        };
        barreAjoutLien.appendChild(bCreerSuite);
        chEdges.appendChild(barreAjoutLien);
        carte.appendChild(chEdges);
      }
      zone.appendChild(carte);
    });
    parent.appendChild(zone);
  }

  // ------------------------------------------------------------- Éditeur de blocs visuels (Fiche / Protocole / Médicament)
  function rendreEditeurBlocs(parent, brouillon, champ, rafraichirEditeur) {
    const blocs = parserHtmlEnBlocs(brouillon[champ] || "");
    const sync = () => { brouillon[champ] = blocsVersHtml(blocs); };

    const zone = h("div", { style: "margin-top:10px" });
    zone.appendChild(h("h3", {}, `Contenu de la section « ${champ === "fiche" ? "Fiche" : "Protocole"} »`));

    const barreAjout = h("div", { class: "adm-palette" });
    [
      ["+ Titre", () => blocs.push({ type: "titre", niveau: "h3", texte: "Nouveau titre" })],
      ["+ Texte / Encadré", () => blocs.push({ type: "texte", style: "normal", texte: "Texte à compléter" })],
      ["+ Liste", () => blocs.push({ type: "liste", ordonnee: false, lignes: ["Premier point", "Second point"] })],
      ["+ Tableau", () => blocs.push({ type: "tableau", entete: true, grille: [["Critère", "Valeur"], ["Ligne 1", "Détail"]] })],
      ["+ Image", () => blocs.push({ type: "image", src: "images/logo_sdis44.png", alt: "Illustration", legende: "" })]
    ].forEach(([lab, fn]) => {
      const b = h("button", { type: "button", class: "adm-btn petit-btn" }, lab);
      b.onclick = () => { fn(); sync(); rafraichirEditeur(); };
      barreAjout.appendChild(b);
    });
    zone.appendChild(barreAjout);

    blocs.forEach((b, idx) => {
      const item = h("div", { class: "adm-bloc-item" });
      const tete = h("div", { class: "adm-item-tete" });
      const nomsTypes = { titre: "Titre", texte: "Texte / Encadré", liste: "Liste", tableau: "Tableau", image: "Image" };
      tete.appendChild(h("div", { class: "adm-item-titre" }, `${idx + 1}. ${nomsTypes[b.type] || b.type}`));
      const outils = h("div", { class: "adm-item-outils" });
      const bH = h("button", { type: "button", class: "adm-btn petit-btn", "aria-label": "Monter le bloc" }, "↑");
      bH.disabled = idx === 0;
      bH.onclick = () => { [blocs[idx - 1], blocs[idx]] = [blocs[idx], blocs[idx - 1]]; sync(); rafraichirEditeur(); };
      const bB = h("button", { type: "button", class: "adm-btn petit-btn", "aria-label": "Descendre le bloc" }, "↓");
      bB.disabled = idx === blocs.length - 1;
      bB.onclick = () => { [blocs[idx], blocs[idx + 1]] = [blocs[idx + 1], blocs[idx]]; sync(); rafraichirEditeur(); };
      const bDup = h("button", { type: "button", class: "adm-btn petit-btn" }, "Dupliquer");
      bDup.onclick = () => { blocs.splice(idx + 1, 0, JSON.parse(JSON.stringify(b))); sync(); rafraichirEditeur(); };
      const bSup = h("button", { type: "button", class: "adm-btn petit-btn danger", "aria-label": "Supprimer le bloc" }, "🗑");
      bSup.onclick = () => { blocs.splice(idx, 1); sync(); rafraichirEditeur(); };
      outils.append(bH, bB, bDup, bSup);
      tete.appendChild(outils);
      item.appendChild(tete);

      if (b.type === "titre") {
        const g = h("div", { class: "adm-grille" });
        const cNiv = h("div", { class: "adm-champ" }, `<label>Niveau</label><select>
          <option value="h2"${b.niveau === "h2" ? " selected" : ""}>Grand titre (H2)</option>
          <option value="h3"${b.niveau === "h3" ? " selected" : ""}>Sous-titre (H3)</option>
          <option value="h4"${b.niveau === "h4" ? " selected" : ""}> Rubrique (H4)</option>
        </select>`);
        cNiv.querySelector("select").onchange = e => { b.niveau = e.target.value; sync(); };
        const cTxt = h("div", { class: "adm-champ" }, `<label>Intitulé</label><input type="text" value="${esc(b.texte || "")}">`);
        cTxt.querySelector("input").oninput = e => { b.texte = e.target.value; sync(); };
        g.append(cNiv, cTxt);
        item.appendChild(g);
      } else if (b.type === "texte") {
        const cSt = h("div", { class: "adm-champ" }, `<label>Style</label><select>
          <option value="normal"${b.style === "normal" ? " selected" : ""}>Paragraphe standard</option>
          <option value="warning"${b.style === "warning" ? " selected" : ""}>Encadré Action / Attention (jaune)</option>
          <option value="info"${b.style === "info" ? " selected" : ""}>Encadré Bilan / Information (bleu)</option>
          <option value="success"${b.style === "success" ? " selected" : ""}>Encadré Inclusion / Objectif (vert)</option>
          <option value="danger"${b.style === "danger" ? " selected" : ""}>Encadré Alerte / Contre-indication (rouge)</option>
        </select>`);
        cSt.querySelector("select").onchange = e => { b.style = e.target.value; sync(); };
        const cTxt = h("div", { class: "adm-champ" }, `<label>Texte</label><textarea>${esc(b.texte || "")}</textarea>`);
        cTxt.querySelector("textarea").oninput = e => { b.texte = e.target.value; sync(); };
        item.append(cSt, cTxt);
      } else if (b.type === "liste") {
        const chk = h("label", { class: "adm-check" }, `<input type="checkbox"${b.ordonnee ? " checked" : ""}><span>Liste numérotée (1, 2, 3…)</span>`);
        chk.querySelector("input").onchange = e => { b.ordonnee = e.target.checked; sync(); };
        const cTxt = h("div", { class: "adm-champ", style: "margin-top:6px" }, `<label>Éléments (un par ligne)</label><textarea>${esc((b.lignes || []).join("\n"))}</textarea>`);
        cTxt.querySelector("textarea").oninput = e => { b.lignes = e.target.value.split("\n"); sync(); };
        item.append(chk, cTxt);
      } else if (b.type === "tableau") {
        const chk = h("label", { class: "adm-check" }, `<input type="checkbox"${b.entete ? " checked" : ""}><span>Première ligne en en-tête</span>`);
        chk.querySelector("input").onchange = e => { b.entete = e.target.checked; sync(); rafraichirEditeur(); };
        const wrapT = h("div", { class: "adm-table-ed" });
        const tbl = h("table");
        b.grille.forEach((row, ri) => {
          const tr = h("tr");
          row.forEach((cell, ci) => {
            const td = h(b.entete && ri === 0 ? "th" : "td");
            const inp = h("input", { type: "text", value: cell, "aria-label": `Ligne ${ri + 1} colonne ${ci + 1}` });
            inp.oninput = e => { b.grille[ri][ci] = e.target.value; sync(); };
            td.appendChild(inp);
            tr.appendChild(td);
          });
          tbl.appendChild(tr);
        });
        wrapT.appendChild(tbl);
        const tBtns = h("div", { class: "adm-actions" });
        const bAddR = h("button", { type: "button", class: "adm-btn petit-btn" }, "+ Ligne");
        bAddR.onclick = () => { b.grille.push(new Array(b.grille[0]?.length || 2).fill("")); sync(); rafraichirEditeur(); };
        const bRemR = h("button", { type: "button", class: "adm-btn petit-btn" }, "− Ligne");
        bRemR.disabled = b.grille.length <= 1;
        bRemR.onclick = () => { b.grille.pop(); sync(); rafraichirEditeur(); };
        const bAddC = h("button", { type: "button", class: "adm-btn petit-btn" }, "+ Colonne");
        bAddC.onclick = () => { b.grille.forEach(r => r.push("")); sync(); rafraichirEditeur(); };
        const bRemC = h("button", { type: "button", class: "adm-btn petit-btn" }, "− Colonne");
        bRemC.disabled = (b.grille[0]?.length || 1) <= 1;
        bRemC.onclick = () => { b.grille.forEach(r => r.pop()); sync(); rafraichirEditeur(); };
        tBtns.append(bAddR, bRemR, bAddC, bRemC);
        item.append(chk, wrapT, tBtns);
      } else if (b.type === "image") {
        const apercu = h("img", { class: "adm-apercu-img", src: b.src, alt: b.alt || "" });
        const g = h("div", { class: "adm-grille" });
        const cSrc = h("div", { class: "adm-champ" }, `<label>Chemin ou image intégrée</label><input type="text" value="${esc(b.src || "")}">`);
        cSrc.querySelector("input").oninput = e => { b.src = e.target.value; apercu.src = b.src; sync(); };
        const cFichier = h("div", { class: "adm-champ" }, `<label>Ou importer une image locale (hors ligne)</label><input type="file" accept="image/png,image/jpeg,image/webp,image/gif">`);
        cFichier.querySelector("input").onchange = e => {
          const f = e.target.files?.[0];
          if (!f) return;
          const rd = new FileReader();
          rd.onload = () => {
            b.src = String(rd.result);
            cSrc.querySelector("input").value = b.src;
            apercu.src = b.src;
            sync();
          };
          rd.readAsDataURL(f);
        };
        const cLeg = h("div", { class: "adm-champ" }, `<label>Légende</label><input type="text" value="${esc(b.legende || "")}">`);
        cLeg.querySelector("input").oninput = e => { b.legende = e.target.value; sync(); };
        g.append(cSrc, cFichier, cLeg);
        item.append(apercu, g);
      }
      zone.appendChild(item);
    });
    parent.appendChild(zone);
  }

  // ------------------------------------------------------------- Création d'un nouveau protocole depuis zéro
  function construireFormulaireCreation(surCreation) {
    const f = h("form", { class: "adm-carte" }, `
      <h2>Créer un nouveau protocole</h2>
      <div class="adm-grille">
        <div class="adm-champ">
          <label for="adm-nv-code">Code du protocole (ex. 10A, 10E, CO1)</label>
          <input id="adm-nv-code" type="text" required maxlength="18" placeholder="ex. 10A">
        </div>
        <div class="adm-champ">
          <label for="adm-nv-titre">Titre du protocole</label>
          <input id="adm-nv-titre" type="text" required placeholder="ex. Intoxication au monoxyde de carbone">
        </div>
        <div class="adm-champ">
          <label for="adm-nv-public">Public / Rubrique</label>
          <select id="adm-nv-public">
            <option value="Adulte et enfant ≥ 15 ans">Adulte et enfant ≥ 15 ans</option>
            <option value="Enfant < 15 ans">Enfant &lt; 15 ans</option>
            <option value="Actes de télémédecine">Actes de télémédecine</option>
            <option value="Soutien sanitaire opérationnel">Soutien sanitaire opérationnel</option>
            <option value="Généralités et annexes">Généralités et annexes</option>
          </select>
        </div>
        <div class="adm-champ">
          <label for="adm-nv-modele">Point de départ</label>
          <select id="adm-nv-modele">
            <option value="vide">Gabarit vide (à partir de zéro)</option>
            <option value="guide">Modèle structuré (Actes, Décision OUI/NON, Appel 15)</option>
            ${Object.keys(P).map(c => `<option value="copie:${esc(c)}">Copier ${esc(c)} · ${esc(P[c].titre.slice(0, 42))}</option>`).join("")}
          </select>
        </div>
      </div>
      <div class="adm-champ">
        <span class="adm-label">Onglets à inclure</span>
        <div class="adm-checks">
          <label class="adm-check"><input type="checkbox" id="adm-nv-fiche" checked><span>Fiche</span></label>
          <label class="adm-check"><input type="checkbox" id="adm-nv-logi" checked><span>Logigramme</span></label>
          <label class="adm-check"><input type="checkbox" id="adm-nv-proto" checked><span>Protocole</span></label>
        </div>
      </div>
      <p class="adm-erreur" hidden></p>
      <div class="adm-actions">
        <button type="submit" class="adm-btn primaire">Créer le protocole et l’éditer</button>
      </div>
    `);
    f.onsubmit = async e => {
      e.preventDefault();
      const err = f.querySelector(".adm-erreur");
      err.hidden = true;
      const code = f.querySelector("#adm-nv-code").value.trim().toUpperCase().replace(/[^A-Z0-9-]/g, "");
      const titre = f.querySelector("#adm-nv-titre").value.trim();
      const groupe = f.querySelector("#adm-nv-public").value;
      const modele = f.querySelector("#adm-nv-modele").value;
      const incFiche = f.querySelector("#adm-nv-fiche").checked;
      const incLogi = f.querySelector("#adm-nv-logi").checked;
      const incProto = f.querySelector("#adm-nv-proto").checked;

      if (!code) { err.textContent = "Indiquer un code alphanumérique (ex. 10A ou CO1)."; err.hidden = false; return; }
      if (P[code]) { err.textContent = `Le code ${code} existe déjà.`; err.hidden = false; return; }
      if (!titre) { err.textContent = "Indiquer un titre."; err.hidden = false; return; }
      if (!incFiche && !incLogi && !incProto) { err.textContent = "Activer au moins un onglet."; err.hidden = false; return; }

      let data;
      if (modele.startsWith("copie:")) {
        const srcCode = modele.slice(6);
        data = JSON.parse(JSON.stringify(P[srcCode]));
        data.code = code;
        data.titre = titre;
        data.groupe = groupe;
        if (!incFiche) data.fiche = "";
        if (!incLogi) data.logi = null;
        if (!incProto) data.protocole = "";
      } else if (modele === "guide") {
        data = {
          code,
          titre,
          groupe,
          meds: [],
          fiche: incFiche ? `<h3><strong>ACTES SECOURISTES</strong></h3>\n<p class="callout warning">Sécuriser la zone et évaluer l’état de la victime</p>\n<h3><strong>BILAN PARAMÉDICAL</strong></h3>\n<p class="callout info">Constantes : FR, SpO₂, FC, PA, conscience</p>` : "",
          protocole: incProto ? `<h4><strong>CRITÈRES D'INCLUSION</strong></h4>\n<p class="callout success">${esc(titre)}</p>\n<h4><strong>CONDUITE À TENIR</strong></h4>\n<ul><li>Bilan complet et transmission au CRRA 15</li></ul>` : "",
          logi: incLogi ? {
            box: [0, 0, 700, 900],
            start: "depart",
            nodes: [
              { id: "depart", k: "titre", txt: titre, html: texteVersHtmlNoeud(titre, true), bold: true, rounded: true, dashed: false, meds: [], liensProtos: [], infoBulle: "" },
              { id: "dec1", k: "question", txt: "Signe de gravité présent ?", html: texteVersHtmlNoeud("Signe de gravité présent ?", false), bold: false, rounded: false, dashed: false, meds: [], liensProtos: [], infoBulle: "" },
              { id: "act_oui", k: "appel", txt: "15", html: texteVersHtmlNoeud("15", false), bold: false, rounded: true, dashed: false, meds: [], liensProtos: [], infoBulle: "Transmission urgente au médecin régulateur" },
              { id: "act_non", k: "action", txt: "Surveillance rapprochée et bilan", html: texteVersHtmlNoeud("Surveillance rapprochée et bilan", false), bold: false, rounded: false, dashed: false, meds: [], liensProtos: [], infoBulle: "" },
              { id: "fin1", k: "fin", txt: "Suivre la régulation médicale", html: texteVersHtmlNoeud("Suivre la régulation médicale", false), bold: false, rounded: true, dashed: false, meds: [], liensProtos: [], infoBulle: "" }
            ],
            edges: [
              { id: "e1", s: "depart", t: "dec1", label: "" },
              { id: "e2", s: "dec1", t: "act_oui", label: "OUI" },
              { id: "e3", s: "dec1", t: "act_non", label: "NON" },
              { id: "e4", s: "act_oui", t: "fin1", label: "" },
              { id: "e5", s: "act_non", t: "fin1", label: "" }
            ],
            icons: [],
            notes: []
          } : null
        };
      } else {
        data = {
          code,
          titre,
          groupe,
          meds: [],
          fiche: incFiche ? `<h3><strong>FICHE</strong></h3>\n<p>Contenu initial à compléter.</p>` : "",
          protocole: incProto ? `<h3><strong>PROTOCOLE</strong></h3>\n<p>Conduite à tenir à compléter.</p>` : "",
          logi: incLogi ? {
            box: [0, 0, 700, 600],
            start: "depart",
            nodes: [
              { id: "depart", k: "titre", txt: titre, html: texteVersHtmlNoeud(titre, true), bold: true, rounded: true, dashed: false, meds: [], liensProtos: [], infoBulle: "" }
            ],
            edges: [],
            icons: [],
            notes: []
          } : null
        };
      }

      await sauvegarderModification({
        id: `p/${code}`,
        type: "p",
        code,
        cree: true,
        data,
        resume: `Création du protocole ${code} (${titre})`
      });
      modeEditionPage = true;
      noeudSelectionne = "depart";
      if (surCreation) surCreation(code);
      location.hash = `#/p/${code}/${incLogi ? "logi" : incFiche ? "fiche" : "protocole"}`;
    };
    return f;
  }

  // ------------------------------------------------------------- Page principale d'administration (#/admin)
  async function pageAdmin(app) {
    document.title = "Mode admin · PISU 44";
    const wrap = h("div", { class: "contenu" });
    wrap.appendChild(h("h1", { class: "h-rub" }, "Administration locale"));
    wrap.appendChild(h("p", { class: "petit" }, "Les modifications restent uniquement sur cet appareil (IndexedDB), en surcouche du carnet officiel. Tout élément modifié ou créé affiche « modifié, non validé SDIS » et désactive le calcul automatique des doses issues des fiches SDIS."));
    app.appendChild(wrap);

    const configure = await codeEstConfigure();
    if (!configure) {
      const carte = h("form", { class: "adm-carte" }, `
        <h2>Choisir un code admin local</h2>
        <p class="petit">Ce code protège l’accès à l’éditeur sur cet appareil. Seule son empreinte salée (PBKDF2-SHA-256) est stockée localement ; il n’est jamais enregistré en clair ni exporté.</p>
        <div class="adm-grille">
          <div class="adm-champ">
            <label for="adm-code-1">Nouveau code local (4 caractères min.)</label>
            <input id="adm-code-1" type="password" autocomplete="new-password" required minlength="4">
          </div>
          <div class="adm-champ">
            <label for="adm-code-2">Confirmer le code</label>
            <input id="adm-code-2" type="password" autocomplete="new-password" required minlength="4">
          </div>
        </div>
        <p class="adm-erreur" hidden></p>
        <div class="adm-actions">
          <button type="submit" class="adm-btn primaire">Enregistrer le code et ouvrir l’admin</button>
        </div>
      `);
      carte.onsubmit = async e => {
        e.preventDefault();
        const err = carte.querySelector(".adm-erreur");
        const c1 = carte.querySelector("#adm-code-1").value;
        const c2 = carte.querySelector("#adm-code-2").value;
        if (c1.length < 4) { err.textContent = "Le code doit comporter au moins 4 caractères."; err.hidden = false; return; }
        if (c1 !== c2) { err.textContent = "Les deux codes ne correspondent pas."; err.hidden = false; return; }
        try {
          await definirCodeSecret(c1);
          APP.rafraichir();
        } catch (ex) {
          err.textContent = ex.message || String(ex);
          err.hidden = false;
        }
      };
      wrap.appendChild(carte);
      return;
    }

    if (!deverrouille) {
      const carte = h("form", { class: "adm-carte" }, `
        <h2>Déverrouiller le mode admin</h2>
        <div class="adm-champ">
          <label for="adm-code-saisi">Code local</label>
          <input id="adm-code-saisi" type="password" autocomplete="current-password" required>
        </div>
        <p class="adm-erreur" hidden></p>
        <div class="adm-actions">
          <button type="submit" class="adm-btn primaire">Déverrouiller</button>
          <button type="button" class="adm-btn danger adm-raz-code">Oubli du code : tout remettre à l’original SDIS</button>
        </div>
      `);
      carte.onsubmit = async e => {
        e.preventDefault();
        const err = carte.querySelector(".adm-erreur");
        const ok = await verifierCodeSecret(carte.querySelector("#adm-code-saisi").value);
        if (!ok) { err.textContent = "Code incorrect."; err.hidden = false; return; }
        APP.rafraichir();
      };
      const bRaz = carte.querySelector(".adm-raz-code");
      bRaz.onclick = async () => {
        if (!bRaz.dataset.confirme) {
          bRaz.dataset.confirme = "1";
          bRaz.textContent = "Confirmer : effacer les modifications locales et le code";
          return;
        }
        await toutRevenirALOriginal(true);
      };
      wrap.appendChild(carte);
      return;
    }

    // Session déverrouillée : tableau de bord complet
    const barreHaut = h("div", { class: "adm-actions", style: "margin-bottom:14px" });
    const bLock = h("button", { type: "button", class: "adm-btn" }, "🔒 Verrouiller la session admin");
    bLock.onclick = () => { activerSession(false); APP.rafraichir(); };
    barreHaut.appendChild(bLock);
    wrap.appendChild(barreHaut);

    // 1. Créer un protocole depuis zéro
    wrap.appendChild(construireFormulaireCreation());

    // 2. Liste des surcouches actives
    const overlays = await lireOverlays();
    const cModifs = h("section", { class: "adm-carte" });
    cModifs.appendChild(h("h2", {}, `Contenus modifiés ou créés (${overlays.length})`));
    if (!overlays.length) {
      cModifs.appendChild(h("p", { class: "petit" }, "Aucune modification locale active : toutes les pages affichent l’original du SDIS 44."));
    } else {
      overlays.forEach(ov => {
        const href = ov.type === "p" ? `#/p/${ov.code}` : ov.type === "med" ? `#/med/${ov.code}` : `#/t/${ov.code}`;
        const titre = ov.data?.titre || ov.data?.dci || ov.code;
        const lig = h("div", { class: "adm-hist-ligne" });
        lig.appendChild(h("div", {}, `<a href="${esc(href)}"><b>${esc(ov.code)}</b> · ${esc(titre)}</a> <span class="adm-marqueur">${ov.cree ? "créé" : "modifié"}, non validé SDIS</span>`));
        const act = h("div", { class: "adm-item-outils" });
        const bEd = h("a", { class: "adm-btn petit-btn", href }, "Ouvrir / Éditer");
        bEd.onclick = () => { modeEditionPage = true; };
        const bRev = h("button", { type: "button", class: "adm-btn petit-btn danger" }, ov.cree ? "Supprimer" : "Revenir à l’original");
        bRev.onclick = () => revenirALOriginal(ov.id);
        act.append(bEd, bRev);
        lig.appendChild(act);
        cModifs.appendChild(lig);
      });
      const bToutRaz = h("button", { type: "button", class: "adm-btn danger", style: "margin-top:10px" }, "↺ Tout remettre à l’original SDIS");
      bToutRaz.onclick = () => {
        if (!bToutRaz.dataset.ok) { bToutRaz.dataset.ok = "1"; bToutRaz.textContent = "Toucher encore pour tout remettre à l’original"; return; }
        toutRevenirALOriginal(false);
      };
      cModifs.appendChild(bToutRaz);
    }
    wrap.appendChild(cModifs);

    // 3. Export / Import JSON
    const cJson = h("section", { class: "adm-carte" }, `
      <h2>Exporter / Importer les modifications (JSON)</h2>
      <p class="petit">L’export JSON contient toutes vos créations et surcouches locales sans code secret ni jeton, pour sauvegarde, transfert vers un autre appareil ou intégration ultérieure au dépôt.</p>
      <div class="adm-actions">
        <button type="button" class="adm-btn primaire adm-exp-btn">Exporter le fichier JSON</button>
        <label class="adm-btn" style="cursor:pointer">
          <span>Importer un fichier JSON</span>
          <input type="file" class="adm-imp-file" accept=".json,application/json" hidden>
        </label>
        <label class="adm-check"><input type="checkbox" class="adm-imp-remplacer"><span>Remplacer les modifications existantes à l’import</span></label>
      </div>
      <p class="adm-json-msg petit" style="margin-top:8px" hidden></p>
    `);
    const msgJson = cJson.querySelector(".adm-json-msg");
    cJson.querySelector(".adm-exp-btn").onclick = async () => {
      await telechargerExportJson();
      msgJson.textContent = "Export JSON généré.";
      msgJson.hidden = false;
    };
    cJson.querySelector(".adm-imp-file").onchange = async e => {
      const f = e.target.files?.[0];
      if (!f) return;
      try {
        const txt = await f.text();
        const nbImp = await importerPayloadJson(txt, cJson.querySelector(".adm-imp-remplacer").checked);
        msgJson.textContent = `${nbImp} modification(s) importée(s).`;
        msgJson.hidden = false;
      } catch (ex) {
        msgJson.textContent = `Erreur d’import : ${ex.message || ex}`;
        msgJson.hidden = false;
      }
    };
    wrap.appendChild(cJson);

    // 4. Historique des révisions
    const hist = await lireHistorique();
    const cHist = h("section", { class: "adm-carte" });
    cHist.appendChild(h("h2", {}, `Historique local (${hist.length})`));
    if (!hist.length) {
      cHist.appendChild(h("p", { class: "petit" }, "Aucune révision enregistrée pour le moment."));
    } else {
      hist.slice(0, 25).forEach(rev => {
        const dTxt = new Date(rev.date).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" });
        const lig = h("div", { class: "adm-hist-ligne" });
        lig.appendChild(h("div", {}, `<b>#${rev.rev}</b> · ${esc(dTxt)} · ${esc(rev.resume || rev.action)} <small>(${esc(rev.id)})</small>`));
        if (rev.id !== "*" || Array.isArray(rev.avant)) {
          const bRest = h("button", { type: "button", class: "adm-btn petit-btn" }, "Restaurer");
          bRest.onclick = () => restaurerRevision(rev);
          lig.appendChild(bRest);
        }
        cHist.appendChild(lig);
      });
    }
    wrap.appendChild(cHist);

    // 5. Changement du code secret local
    const cSecu = h("details", { class: "adm-carte" }, `
      <summary style="font-weight:800;cursor:pointer;min-height:32px">Changer le code admin local</summary>
      <form class="adm-chg-code" style="margin-top:10px">
        <div class="adm-grille">
          <div class="adm-champ"><label>Code actuel</label><input type="password" class="c-anc" required></div>
          <div class="adm-champ"><label>Nouveau code (4 car. min.)</label><input type="password" class="c-nv" required minlength="4"></div>
        </div>
        <p class="adm-erreur" hidden></p>
        <button type="submit" class="adm-btn">Mettre à jour le code</button>
      </form>
    `);
    cSecu.querySelector("form").onsubmit = async e => {
      e.preventDefault();
      const err = cSecu.querySelector(".adm-erreur");
      const ok = await verifierCodeSecret(cSecu.querySelector(".c-anc").value);
      if (!ok) { err.textContent = "Code actuel incorrect."; err.hidden = false; return; }
      await definirCodeSecret(cSecu.querySelector(".c-nv").value);
      cSecu.open = false;
    };
    wrap.appendChild(cSecu);
  }

  // ------------------------------------------------------------- Décoration des pages (Bandeau Garde-fou + Barre d'édition en direct)
  function cibleRoute(r) {
    let m;
    if ((m = r.match(/^#\/p\/([^/]+)(?:\/([a-z]+))?/i)) && P[m[1]]) return { id: `p/${m[1]}`, type: "p", code: m[1], partie: m[2] };
    if ((m = r.match(/^#\/med\/(M\d+)/i)) && M[m[1]]) return { id: `med/${m[1]}`, type: "med", code: m[1], partie: "fiche" };
    if ((m = r.match(/^#\/t\/([a-z0-9-]+)/i)) && TECH[m[1]]) return { id: `t/${m[1]}`, type: "t", code: m[1], partie: "fiche" };
    return null;
  }

  function apresRoute(r, app) {
    if (r === "#/admin") return;
    const cible = cibleRoute(r);

    // 1. Garde-fou permanent (même session verrouillée !) sur toute page modifiée ou créée
    if (cible && MODIFIES.has(cible.id)) {
      const infoMod = MODIFIES.get(cible.id);
      const garde = h("div", { class: "adm-garde", role: "region", "aria-label": "Avertissement contenu modifié" });
      garde.appendChild(h("div", { class: "adm-garde-txt" },
        `<b>⚠ Contenu modifié, non validé SDIS</b>` +
        `<span>${infoMod.cree ? "Protocole créé localement sur cet appareil." : "Surcouche locale active : l’original du SDIS 44 est préservé."} Aucune dose modifiée n’est présentée comme issue de la fiche SDIS.</span>`
      ));
      const bRev = h("button", { type: "button", class: "b adm-revenir-page" }, infoMod.cree ? "Supprimer ce protocole local" : "Revenir à l’original");
      bRev.onclick = () => revenirALOriginal(cible.id);
      garde.appendChild(bRev);
      const tete = app.querySelector(".p-tete");
      if (tete) tete.after(garde); else app.prepend(garde);
    }

    // 2. Si la session admin est déverrouillée : barre d'actions contextuelle
    if (!deverrouille) return;

    const barre = h("div", { class: "adm-barre", role: "region", "aria-label": "Outils mode admin" });
    barre.appendChild(h("span", { class: "adm-barre-etat" }, "✎ Mode admin actif"));

    if (cible && (cible.type === "p" || cible.type === "med")) {
      const bEdit = h("button", { type: "button", class: "adm-btn" + (modeEditionPage ? " primaire" : "") },
        modeEditionPage ? "Fermer l’éditeur" : "✎ Modifier cette page");
      bEdit.onclick = () => { modeEditionPage = !modeEditionPage; APP.rafraichir(); };
      barre.appendChild(bEdit);
    }
    const bAdmin = h("a", { class: "adm-btn", href: "#/admin" }, "+ Nouveau / Export JSON");
    const bLock = h("button", { type: "button", class: "adm-btn" }, "🔒 Verrouiller");
    bLock.onclick = () => { activerSession(false); APP.rafraichir(); };
    barre.append(bAdmin, bLock);

    const ancre = app.querySelector(".adm-garde") || app.querySelector(".p-tete");
    if (ancre) ancre.after(barre); else app.prepend(barre);

    // 3. Ouvrir le panneau d'édition si actif sur la page courante
    if (modeEditionPage && cible && (cible.type === "p" || cible.type === "med")) {
      const zoneContenu = app.querySelector(".contenu") || app;
      const selectionnerNoeud = ouvrirEditeurPage(zoneContenu, cible.type, cible.code, cible.partie);

      // Raccourcis directs sur chaque nœud rendu dans l'aperçu du logigramme
      app.querySelectorAll(".lg[data-code='" + cible.code + "'] .lg-nw").forEach(nw => {
        const nid = nw.dataset.nid || nw.id.replace(/^n-/, "");
        const nBarre = h("div", { class: "adm-noeud-barre" });
        const bSel = h("button", { type: "button" }, "✎ Éditer ce nœud");
        bSel.onclick = ev => {
          ev.stopPropagation();
          if (selectionnerNoeud) selectionnerNoeud(nid);
        };
        nBarre.appendChild(bSel);
        nw.querySelector(".lg-n")?.appendChild(nBarre);
      });
    }
  }

  window.__PISU_ADMIN = {
    pageAdmin,
    apresRoute,
    revenirALOriginal,
    exporterJson: genererPayloadExport,
    importerPayloadJson
  };

  // Chargement initial des surcouches locales au démarrage (hors ligne compris)
  synchroniserDepuisDB(true).catch(err => console.error("IndexedDB admin :", err));
})();
