/* SDIS 44 – stricte 2024 : l'interface interactive moderne déroulant les logigrammes, fiches, protocoles,
   médicaments, annexes et documents techniques du SDIS 44, sans aucun calcul de dose, barre victime ni ajout hors carnet. */
(() => {
  const P = window.PISU_PAGES || {}, M = window.PISU_MEDS || {};
  const T = window.PISU_TECH || { cats: [], fiches: [] };
  const TECH = Object.fromEntries(T.fiches.map(f => [f.id, f]));
  const app = document.getElementById("app");
  const $ = (s, r = document) => r.querySelector(s);
  const h = (tag, attrs = {}, html) => {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    if (html !== undefined) e.innerHTML = html;
    return e;
  };
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const store = {
    get(k) { try { return localStorage.getItem(k); } catch (_) { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch (_) {} }
  };
  const calme = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
  const classeCode = c => /SSO$/.test(c) ? "sso" : /AT$/.test(c) ? "at" : /E$/.test(c) ? "e" : /^M/.test(c) ? "med" : /A$/.test(c) ? "a" : "gen";
  const estGen = c => /^(GEN|ANNEXE)/.test(c);
  const paire = c => { const m = /^([1-9])([AE])$/.exec(c); return m ? m[1] + (m[2] === "A" ? "E" : "A") : null; };
  const PROTO_AT = ["1AT", "2AT"], PROTO_SSO = ["1SSO", "2SSO", "3SSO", "4SSO", "5SSO"];
  const ORDRE_GEN = [
    "GEN-explications-pisu", "GEN-explications-logigrammes", "GEN-marche-generale",
    "ANNEXE-bilan-circonstanciel", "ANNEXE-bilan-primaire", "ANNEXE-bilan-secondaire-glasgow",
    "ANNEXE-constantes-apgar-malinas", "GEN-acronymes"
  ];

  // Thème clair / sombre / système
  const themeBtn = $("#theme");
  const THEMES = ["auto", "light", "dark"], NOMS = { auto: "◐", light: "☀", dark: "☾" };
  function appliquerTheme(t) {
    if (t === "auto") document.documentElement.removeAttribute("data-theme");
    else document.documentElement.setAttribute("data-theme", t);
    themeBtn.textContent = NOMS[t];
    store.set("pisu-theme", t);
    themeBtn.setAttribute("aria-label", `Thème : ${{ auto: "celui du système", light: "clair", dark: "sombre" }[t]}. Toucher pour changer.`);
  }
  appliquerTheme(store.get("pisu-theme") || "auto");
  themeBtn.onclick = () => appliquerTheme(THEMES[(THEMES.indexOf(store.get("pisu-theme") || "auto") + 1) % 3]);

  // Agrandissement plein écran des pages de fiches techniques au toucher
  document.addEventListener("click", e => {
    const im = e.target.closest?.(".t-page img, .source-sdis img");
    if (!im) return;
    e.preventDefault();
    e.stopPropagation();
    const z = h("div", { class: "prep-grand", role: "dialog", "aria-label": im.alt || "Document" },
      `<img src="${esc(im.getAttribute("src"))}" alt="${esc(im.alt || "")}"><p>${esc((im.alt || "").slice(0, 80))} · toucher pour fermer</p>`);
    const fermer = () => { z.remove(); document.removeEventListener("keydown", escKey); };
    const escKey = ev => { if (ev.key === "Escape") fermer(); };
    z.addEventListener("click", fermer);
    document.addEventListener("keydown", escKey);
    document.body.appendChild(z);
  }, true);

  // Logigramme interactif déroulable (strictement le contenu et les renvois du carnet 2024)
  const KIND = {
    titre: ["Départ", "titre"], question: ["Décision", "question"], medicament: ["Médicament", "medicament"],
    action: ["Action", "action"], appel: ["Appel CRRA 15", "appel"], orientation: ["Orientation", "orientation"],
    renvoi: ["Renvoi", "renvoi"], fin: ["Fin du logigramme", "fin"]
  };
  const estQuinze = n => n.k === "appel" && /^\s*(☎\s*)?15\s*$/.test(n.txt);
  const PICTO15 = '<img class="picto15" src="images/icones/appel15.svg" alt="Appel CRRA 15">';
  const premiereLigne = n => estQuinze(n) ? "Appel CRRA 15" : (n.txt || "").split("\n")[0].trim().slice(0, 90);

  function cibles(n) {
    const t = (n.meds || []).filter(m => M[m]).map(m => {
      const d = M[m];
      return { href: `#/med/${m}`, lab: `Fiche ${m} · ${esc(d.spe || d.dci)}` };
    });
    if (/PISU|PSSO|Appliquer/i.test(n.txt || "")) {
      [...new Set(((n.txt || "").match(/\b([1-9] ?[AE]|[12] ?AT|[1-5] ?SSO)\b/g) || []).map(c => c.replace(" ", "")))]
        .filter(c => P[c])
        .forEach(c => t.push({ href: `#/p/${c}`, lab: `Ouvrir le ${c}` }));
    }
    return t;
  }

  function structure(L) {
    if (!L || !Array.isArray(L.nodes) || !L.nodes.length) return [];
    const out = {};
    (L.edges || []).forEach(e => (out[e.s] = out[e.s] || []).push(e));
    const R = {};
    const reach = id => {
      if (R[id]) return R[id];
      const d = { [id]: 0 }, q = [id];
      while (q.length) {
        const u = q.shift();
        (out[u] || []).forEach(e => { if (!(e.t in d)) { d[e.t] = d[u] + 1; q.push(e.t); } });
      }
      return (R[id] = d);
    };
    const fait = new Set();
    const jonction = es => {
      const rs = es.map(e => reach(e.t));
      const communs = Object.keys(rs[0]).filter(k => rs.every(r => k in r));
      if (!communs.length) return null;
      return communs.reduce((a, b) => Math.max(...rs.map(r => r[a])) <= Math.max(...rs.map(r => r[b])) ? a : b);
    };
    function suite(id, stops) {
      const items = [];
      while (id) {
        if (stops.has(id)) break;
        if ([...stops].some(s => id in reach(s)) || fait.has(id)) { items.push({ t: "goto", id }); break; }
        fait.add(id);
        items.push({ t: "n", id });
        const es = out[id] || [];
        if (!es.length) break;
        if (es.length === 1) { id = es[0].t; continue; }
        const m = jonction(es);
        const st2 = new Set(stops);
        if (m) st2.add(m);
        items.push({ t: "split", de: id, branches: es.map(e => ({ e, items: suite(e.t, st2) })) });
        id = m;
      }
      return items;
    }
    return suite(L.start, new Set());
  }

  function carrousel(choix, ong, sp) {
    const cols = () => [...sp.children];
    let act = 0;
    const etroit = () => getComputedStyle(sp).overflowX === "auto";
    const hauteur = () => {
      if (!etroit()) { sp.style.height = ""; return; }
      const c = cols()[act];
      if (c) sp.style.height = c.offsetHeight + 2 + "px";
    };
    const activer = i => {
      if (i === act && sp.style.height) return;
      act = i;
      [...ong.children].forEach((b, k) => b.setAttribute("aria-selected", String(k === i)));
      cols().forEach((c, k) => c.classList.toggle("vue", k === i));
      hauteur();
    };
    ong.addEventListener("click", e => {
      const b = e.target.closest(".lg-og");
      if (!b) return;
      const i = +b.dataset.i;
      activer(i);
      sp.scrollTo({ left: cols()[i].offsetLeft - sp.offsetLeft - parseFloat(getComputedStyle(sp).paddingLeft || 0), behavior: calme() ? "auto" : "smooth" });
    });
    let t;
    sp.addEventListener("scroll", () => {
      clearTimeout(t);
      t = setTimeout(() => {
        const x = sp.scrollLeft + sp.clientWidth / 2;
        let best = 0, d = Infinity;
        cols().forEach((c, k) => {
          const m = c.offsetLeft - sp.offsetLeft + c.offsetWidth / 2, dd = Math.abs(m - x);
          if (dd < d) { d = dd; best = k; }
        });
        activer(best);
        choix.classList.add("vu");
      }, 60);
    }, { passive: true });
    if ("ResizeObserver" in window) {
      const ro = new ResizeObserver(() => hauteur());
      cols().forEach(c => ro.observe(c));
      ro.observe(sp);
    }
    cols()[0]?.classList.add("vue");
    requestAnimationFrame(() => {
      hauteur();
      const sg = document.querySelector(".seg");
      if (sg) document.documentElement.style.setProperty("--colle", Math.round((parseFloat(getComputedStyle(sg).top) || 0) + sg.getBoundingClientRect().height) + "px");
    });
  }

  function logigramme(code, L, prof = 0) {
    const byId = Object.fromEntries(L.nodes.map(n => [n.id, n]));
    const lg = h("div", { class: "lg", "data-code": code });
    const poids = items => Math.max(1, ...items.filter(i => i.t === "split").map(i => i.branches.reduce((a, b) => a + poids(b.items), 0)));

    function dessiner(items, parent) {
      items.forEach((it, i) => {
        if (i > 0 && it.t !== "split") parent.appendChild(h("div", { class: "lg-fl" }));
        if (it.t === "n") {
          const n = byId[it.id];
          if (!n) return;
          const [titre, cl] = KIND[n.k] || KIND.action;
          const wrap = h("div", { class: "lg-nw", id: "n-" + n.id });
          const cs = cibles(n);
          const assoc = !prof ? cs.filter(c => /^#\/p\//.test(c.href)).map(c => c.href.slice(4)).filter(c => P[c]?.logi && c !== code) : [];
          const contenu = (n.k === "question" ? "" : `<span class="lg-k">${titre}</span>`) + `<span class="lg-tx">${estQuinze(n) ? PICTO15 : n.html}</span>`;
          const liens = cs.length ? `<span class="renvois">${cs.map(c => `<a class="b" href="${c.href}">${c.lab} ›</a>`).join(" ")}</span>` : "";
          const noeud = h("div", assoc.length ? { class: `lg-n k-${cl} a-info`, role: "button", tabindex: "0", "aria-expanded": "false" } : { class: `lg-n k-${cl}` },
            contenu + liens + (assoc.length ? `<span class="lg-plus" aria-hidden="true">i</span>` : ""));
          wrap.appendChild(noeud);
          if (assoc.length) {
            const info = h("div", { class: "lg-info", hidden: "" });
            assoc.forEach(autre => {
              const bt = h("button", { type: "button", class: "b lg-imb-b" }, `${picto(autre)}Voir le ${autre} ici`);
              bt.onclick = ev => {
                ev.stopPropagation();
                const z = wrap.querySelector(":scope > .lg-imb-zone");
                if (z) { z.remove(); bt.innerHTML = `${picto(autre)}Voir le ${autre} ici`; return; }
                const zone = h("div", { class: "lg-imb-zone" }, `<p class="lg-imb-t">${picto(autre)}${autre} · ${esc(P[autre].titre)}</p>`);
                zone.appendChild(logigramme(autre, P[autre].logi, prof + 1));
                wrap.appendChild(zone);
                bt.innerHTML = `Fermer le ${autre}`;
              };
              info.appendChild(bt);
            });
            wrap.appendChild(info);
          }
          parent.appendChild(wrap);
        } else if (it.t === "goto") {
          const n = byId[it.id];
          if (n) parent.appendChild(h("a", { class: "lg-goto", href: `#/p/${code}/logi/${n.id}` }, `↓ suite : ${esc(premiereLigne(n))}`));
        } else {
          parent.appendChild(h("div", { class: "lg-fl" }));
          const sp = h("div", { class: "lg-split" });
          const plusieurs = it.branches.length > 1;
          const choix = h("div", { class: "lg-choix" + (plusieurs ? " multi" : "") });
          const ong = plusieurs ? h("div", { class: "lg-onglets", role: "tablist" }) : null;
          it.branches.forEach((br, bi) => {
            const lab = br.e.label || (plusieurs ? "en même temps" : "");
            const sens = /^OUI/i.test(lab) ? "oui" : /^NON/i.test(lab) ? "non" : "par";
            const col = h("div", { class: "lg-br " + sens });
            if (ong) ong.appendChild(h("button", { type: "button", class: "lg-og " + sens, role: "tab", "aria-selected": String(bi === 0), "data-i": String(bi) }, `<span class="og-tx">${esc(lab)}</span>`));
            col.appendChild(h("div", { class: "lg-lab", role: "button", tabindex: "0" }, esc(lab)));
            dessiner(br.items, col);
            if (!br.items.length) col.appendChild(h("div", { class: "lg-vide" }, "↓ rejoint la suite"));
            col.style.flex = `${poids(br.items)} 1 0`;
            sp.appendChild(col);
          });
          if (ong) {
            choix.appendChild(ong);
            choix.appendChild(h("div", { class: "lg-glisse", "aria-hidden": "true" }, `‹ glisser pour voir les ${it.branches.length} choix ›`));
          }
          choix.appendChild(sp);
          parent.appendChild(choix);
          if (ong) carrousel(choix, ong, sp);
        }
      });
    }
    dessiner(structure(L), lg);

    lg.addEventListener("click", e => {
      if (e.target.closest("a")) return;
      const lab = e.target.closest(".lg-lab");
      if (lab) {
        const br = lab.parentElement, freres = [...br.parentElement.children];
        const deja = br.classList.contains("choisie");
        freres.forEach(f => f.classList.remove("choisie", "ecartee"));
        if (!deja) {
          br.classList.add("choisie");
          freres.filter(f => f !== br).forEach(f => f.classList.add("ecartee"));
        }
        return;
      }
      const n = e.target.closest(".lg-n.a-info");
      if (!n) return;
      const info = n.nextElementSibling;
      if (info && info.classList.contains("lg-info")) {
        info.hidden = !info.hidden;
        n.setAttribute("aria-expanded", String(!info.hidden));
      }
    });

    const z = h("div", { class: "logi stricte" });
    z.appendChild(lg);
    if (L.notes && L.notes.some(id => byId[id])) {
      const nb = h("div", { class: "notes-logi" }, `<b class="h">Pendant toute la prise en charge</b>`);
      L.notes.filter(id => byId[id]).forEach(id => {
        const n = byId[id], cs = cibles(n);
        nb.appendChild(h("div", { class: "notes-tx" }, n.html + (cs.length ? `<span class="renvois">${cs.map(c => `<a class="b" href="${c.href}">${c.lab} ›</a>`).join(" ")}</span>` : "")));
      });
      z.appendChild(nb);
    }
    return z;
  }

  // Pictogrammes des protocoles
  const PICTO = {
    1: '<path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z"/><path d="M3 12h4l1.5-3 2.5 6 1.5-3H21"/>',
    2: '<path d="M12 4v8M12 12c-1.5 0-3-1-3-1M12 12c1.5 0 3-1 3-1"/><path d="M9 8c-3 0-5 4-5 8 0 2 1 3 2.5 3S9 17 9 15V8zM15 8c3 0 5 4 5 8 0 2-1 3-2.5 3S15 17 15 15V8z"/>',
    3: '<path d="M12 3s6 7 6 11a6 6 0 0 1-12 0c0-4 6-11 6-11z"/><path d="M9.5 15a2.5 2.5 0 0 0 2.5 2.5"/>',
    4: '<circle cx="12" cy="12" r="8"/><path d="M12 7v6M12 16.5v.5"/>',
    5: '<path d="M9 4a3 3 0 0 0-3 3 3 3 0 0 0-2 5 3 3 0 0 0 2 5 3 3 0 0 0 6 1V5a2 2 0 0 0-3-1zM15 4a3 3 0 0 1 3 3 3 3 0 0 1 2 5 3 3 0 0 1-2 5 3 3 0 0 1-6 1"/><path d="M16 8l-2 4h3l-2 4"/>',
    6: '<path d="M12 21a6 6 0 0 0 6-6c0-4-3-6-3-9-2 1-3 3-3 5-1-1-1.5-2-1.5-3C7 10 6 12.5 6 15a6 6 0 0 0 6 6z"/>',
    7: '<path d="M6 17a3 3 0 0 1 0-6 4 4 0 0 1 7.5-1.5A3.5 3.5 0 1 1 17 17z"/><path d="M8 20h8M10 7c0-2 2-2 2-4M15 7c0-1.5 1.5-1.5 1.5-3"/>',
    8: '<path d="M13 3L5 13h6l-1 8 8-10h-6z"/>',
    9: '<path d="M12 3s5 6 5 9.5a5 5 0 0 1-10 0C7 9 12 3 12 3z"/><path d="M10 13h4M12 11v4"/>',
    "1AT": '<path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z"/><path d="M12 8v5M12 15.5v.5"/>',
    "2AT": '<circle cx="8" cy="9" r="1.6"/><circle cx="14" cy="7" r="1.2"/><circle cx="11" cy="14" r="1.8"/><circle cx="16" cy="13" r="1"/><path d="M19 4v10a2 2 0 1 1-2 3"/>',
    "1SSO": '<path d="M4 15a8 8 0 0 1 16 0z"/><path d="M3 15h18v2H3zM12 7V4"/>',
    "2SSO": '<path d="M12 3l7 3v5c0 5-3.5 8-7 10-3.5-2-7-5-7-10V6z"/><path d="M12 17a3 3 0 0 0 3-3c0-2-1.5-3-1.5-4.5-1 .5-1.5 1.5-1.5 2.5-.5-.5-.7-1-.7-1.5C9.7 11 9 12.5 9 14a3 3 0 0 0 3 3z"/>',
    "3SSO": '<circle cx="12" cy="12" r="4"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M5 19l2-2M17 7l2-2"/>',
    "4SSO": '<path d="M12 2v6"/><circle cx="12" cy="10" r="2"/><path d="M8 13l4 2 4-2M8 13v4l4 3 4-3v-4"/>',
    "5SSO": '<path d="M3 9h18v5a3 3 0 0 1-3 3h-3l-3-3-3 3H6a3 3 0 0 1-3-3z"/><path d="M19 9V5"/>'
  };
  const ENFANT = '<g class="pi-enf"><circle cx="20" cy="20" r="8.5" class="pi-enf-fond"/><circle cx="20" cy="15.6" r="2.3" class="pi-enf-tete"/><path d="M15.8 26v-3.4a4.2 4.2 0 0 1 8.4 0V26z" class="pi-enf-tete"/></g>';
  function picto(c) {
    const m = c.match(/^(\d)([AE])$/), d = PICTO[c] || (m && PICTO[m[1]]);
    if (!d) return "";
    const enf = m && m[2] === "E";
    return `<svg class="picto ${classeCode(c)}" viewBox="0 0 24 24" aria-hidden="true"><g class="pi-tr"${enf ? ' transform="translate(-1.5 -1.5) scale(.85)"' : ""}>${d}</g>${enf ? ENFANT : ""}</svg>`;
  }
  const lienCode = c => `<a class="ligne proto ${classeCode(c)}" href="#/p/${c}">${picto(c)}<span class="code ${classeCode(c)}">${c}</span><span>${esc(P[c].titre)}</span></a>`;
  const listeProtos = suf => [1, 2, 3, 4, 5, 6, 7, 8, 9].filter(i => P[i + suf]).map(i => lienCode(i + suf)).join("");

  // Pages et onglets
  const fiche = html => h("div", { class: "fiche" }, html);
  function sourceSDIS(id, partie) {
    const pages = window.PISU_ORIGINAL?.[id]?.[partie];
    if (!pages?.length) return null;
    const source = h("div", { class: "source-sdis" });
    for (const { page, fichier } of pages) {
      source.appendChild(h("figure", {}, `<img src="${fichier}" width="993" height="1404" alt="PISU 2024, page ${page}" loading="lazy"><figcaption>PISU 2024 · page ${page} · toucher pour agrandir</figcaption>`));
    }
    return source;
  }
  function blocTexteEtOriginal(id, partie, html) {
    const wrap = h("div");
    if (html) wrap.appendChild(fiche(html));
    const orig = sourceSDIS(id, partie);
    if (orig) {
      if (html) {
        const det = h("details", { class: "bloc rappel-fiche" }, "<summary>Page originale du PDF 2024</summary>");
        det.appendChild(orig);
        wrap.appendChild(det);
      } else {
        wrap.appendChild(orig);
      }
    }
    return wrap;
  }
  function onglets(liste, actif, base) {
    const bar = h("nav", { class: "seg", "aria-label": "Parties de la page" });
    liste.forEach(it => bar.appendChild(h("a", { href: `${base}/${it.id}`, "aria-current": String(it.id === actif.id), class: "seg-b" }, it.titre)));
    app.appendChild(bar);
    const z = h("div", { class: "contenu" });
    actif.rendre(z);
    app.appendChild(z);
  }

  // Bandeau d'installation adapté à l'écran réel (jamais Mac sur format téléphone/tactile)
  const installe = () => matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
  let installer = null;
  function plateforme() {
    const u = navigator.userAgent;
    const petitOuTactile = matchMedia("(max-width: 760px)").matches || navigator.maxTouchPoints > 0 || matchMedia("(pointer: coarse)").matches;
    const ios = /iPhone|iPad|iPod/.test(u) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1) || (petitOuTactile && /Safari|AppleWebKit/.test(u) && !/Android|Chrome|Chromium|Edg\//.test(u));
    if (ios) return "ios";
    if (/Android/.test(u)) return "android";
    if (petitOuTactile) return "mobile";
    if (/Firefox\//.test(u)) return "firefox";
    if (/Macintosh/.test(u) && /Safari\//.test(u) && !/Chrome|Chromium|Edg\//.test(u)) return "mac-safari";
    return "bureau";
  }
  function bandeauInstall() {
    if (installe() || !/^https?:$/.test(location.protocol)) return null;
    try { if (+localStorage.getItem("sdis44-bandeau") > Date.now()) return null; } catch (_) {}
    const pf = plateforme();
    const txt = {
      ios: "Pour l’avoir hors ligne : bouton Partager <b>⬆︎</b>, puis <b>« Sur l’écran d’accueil »</b>.",
      android: installer ? "Installer SDIS 44 – stricte 2024 : marche ensuite sans réseau." : "Menu <b>⋮</b> de Chrome, puis <b>« Installer l’application »</b>.",
      mobile: "Pour l’avoir hors ligne : menu du navigateur, puis <b>« Sur l’écran d’accueil »</b>.",
      "mac-safari": "Sur Mac : menu <b>Fichier</b>, puis <b>« Ajouter au Dock »</b>.",
      bureau: installer ? "Installer SDIS 44 – stricte 2024 sur cet ordinateur : marche ensuite sans réseau." : "Chrome ou Edge : icône <b>Installer</b> dans la barre d’adresse.",
      firefox: "Pour l’installer hors ligne, ouvrir cette adresse dans Safari, Chrome ou Edge."
    }[pf];
    const b = h("div", { class: "bandeau-inst", role: "region", "aria-label": "Installer l'application" }, `<img src="icones/icone-180.png" alt="" width="40" height="40"><p>${txt}</p>`);
    if (installer && (pf === "android" || pf === "bureau")) {
      const k = h("button", { type: "button", class: "b bi-ok" }, "Installer");
      k.onclick = async () => { installer.prompt(); await installer.userChoice; installer = null; b.remove(); };
      b.appendChild(k);
    }
    const x = h("button", { type: "button", class: "bi-x", "aria-label": "Masquer" }, "×");
    x.onclick = () => { try { localStorage.setItem("sdis44-bandeau", String(Date.now() + 30 * 864e5)); } catch (_) {} b.remove(); };
    b.appendChild(x);
    return b;
  }

  function pageProtocoles(public_) {
    document.title = "SDIS 44 – stricte 2024";
    let pub = public_ || store.get("sdis44-public");
    pub = pub === "enfants" ? "enfants" : "adultes";
    store.set("sdis44-public", pub);
    const seg = h("nav", { class: "seg seg-pub", "aria-label": "Public" });
    [["adultes", "Adulte <small>≥ 15 ans</small>"], ["enfants", "Enfant <small>&lt; 15 ans</small>"]].forEach(([id, lab]) =>
      seg.appendChild(h("a", { href: `#/${id}`, class: "seg-b " + (id === "enfants" ? "e" : "a"), "aria-current": String(id === pub) }, lab)));
    const bi = bandeauInstall();
    if (bi) app.appendChild(bi);
    app.appendChild(seg);
    app.appendChild(h("div", { class: "contenu accueil" },
      `<section class="bloc">${listeProtos(pub === "enfants" ? "E" : "A")}</section>` +
      `<section class="bloc"><h2>Actes de télémédecine</h2>${PROTO_AT.filter(c => P[c]).map(lienCode).join("")}</section>`));
  }

  function pageSSO() {
    document.title = "SSO · SDIS 44 – stricte 2024";
    app.appendChild(h("div", { class: "contenu accueil" }, `<h1 class="h-rub">Soutien sanitaire opérationnel</h1><section class="bloc">${PROTO_SSO.filter(c => P[c]).map(lienCode).join("")}</section>`));
  }

  function pageMedicaments() {
    document.title = "Médicaments · SDIS 44 – stricte 2024";
    app.appendChild(h("div", { class: "contenu accueil" }, `<h1 class="h-rub">Médicaments</h1><section class="bloc">${Object.values(M).map(m => `<a class="ligne" href="#/med/${m.code}"><span class="code med">${m.code}</span><span>${esc(m.dci)} <small>${esc(m.spe)}</small></span></a>`).join("")}</section>`));
  }

  const refTech = f => [f.ref, f.date || (f.en_ligne ? "en ligne le " + f.en_ligne.split("-").reverse().join("/") : "")].filter(Boolean).join(" · ");
  function pageTechniques() {
    document.title = "Techniques · SDIS 44 – stricte 2024";
    app.appendChild(h("div", { class: "contenu accueil" }, `<h1 class="h-rub">Fiches techniques</h1><p class="petit">Documents du SDIS 44 (SSSM et GED opérationnelle).</p>` +
      T.cats.map(([id, nom]) => {
        const l = T.fiches.filter(f => f.cat === id && f.document);
        return l.length ? `<section class="bloc"><h2>${esc(nom)}</h2>${l.map(f => `<a class="ligne tech" href="#/t/${f.id}"><span>${esc(f.titre)}${refTech(f) ? `<small>${esc(refTech(f))}</small>` : ""}</span></a>`).join("")}</section>` : "";
      }).join("")));
  }

  function pageTech(id) {
    const f = TECH[id];
    document.title = `${f.titre} · SDIS 44 – stricte 2024`;
    const src = f.document ? `<p class="t-src">Source : « ${esc(f.document)} »${f.ref ? `, ${esc(f.ref)}` : ""}${f.date ? `, ${esc(f.date)}` : ""}.</p>` : "";
    app.appendChild(h("div", { class: "p-tete" }, `<div class="pt-tx"><h1>${esc(f.titre)}</h1>${src}</div>`));
    const z = h("div", { class: "contenu tech-c" });
    if (f.pages) {
      z.appendChild(h("div", { class: "t-pages" }, f.pages.map((p, i) =>
        `<figure class="t-page"><img src="techniques/${p}" alt="${esc(f.titre)}, page ${i + 1}" loading="${i < 2 ? "eager" : "lazy"}" decoding="async"><figcaption>Page ${i + 1} / ${f.pages.length} · toucher pour agrandir</figcaption></figure>`).join("")));
    }
    if (f.blocs) {
      const d = h("div", { class: "fiche t-blocs" });
      let ul = null;
      f.blocs.forEach(b => {
        if (b.t !== "li") ul = null;
        if (b.t === "h") d.appendChild(h("h3", {}, esc(b.x)));
        else if (b.t === "p") d.appendChild(h("p", {}, esc(b.x)));
        else if (b.t === "li") { if (!ul) { ul = h("ul"); d.appendChild(ul); } ul.appendChild(h("li", {}, esc(b.x))); }
        else if (b.t === "img") d.appendChild(h("figure", { class: "t-page" }, `<img src="techniques/${b.f}" alt="Illustration du document" loading="lazy" decoding="async">`));
        else if (b.t === "table") d.appendChild(h("table", {}, b.l.map(r => `<tr>${r.map(c => `<td>${esc(c)}</td>`).join("")}</tr>`).join("")));
      });
      z.appendChild(d);
    }
    app.appendChild(z);
  }

  function pageProto(code, partie, cible) {
    const p = P[code];
    document.title = `${estGen(code) ? "" : code + " · "}${p.titre}`;
    const tete = h("div", { class: "p-tete" }, `<div class="pt-tx"><h1>${estGen(code) ? "" : `${picto(code)}<span class="code ${classeCode(code)}">${code}</span>`}${esc(p.titre)}</h1></div>`);
    const autre = paire(code);
    if (autre && P[autre]) {
      tete.appendChild(h("a", { class: "b ae-b", href: `#/p/${autre}/${partie || (p.fiche ? "fiche" : "logi")}`, "aria-label": `Même protocole pour ${/E$/.test(autre) ? "l'enfant" : "l'adulte"}` }, `${autre} ⇄`));
    }
    app.appendChild(tete);
    const liste = [];
    if (p.fiche) {
      liste.push({
        id: "fiche",
        titre: /AT$/.test(code) || estGen(code) ? "Texte" : "Fiche",
        rendre: z => z.appendChild(blocTexteEtOriginal("p/" + code, "fiche", p.fiche))
      });
    }
    if (p.logi) {
      liste.push({
        id: "logi",
        titre: "Logigramme",
        rendre: z => {
          if (p.fiche) {
            const rappel = h("details", { class: "bloc rappel-fiche" }, "<summary>Fiche du protocole</summary>");
            rappel.appendChild(fiche(p.fiche));
            z.appendChild(rappel);
          }
          z.appendChild(logigramme(code, p.logi));
          const origLogi = sourceSDIS("p/" + code, "logi");
          if (origLogi) {
            const det = h("details", { class: "bloc rappel-fiche" }, "<summary>Logigramme original du PDF 2024</summary>");
            det.appendChild(origLogi);
            z.appendChild(det);
          }
        }
      });
    }
    if (p.protocole) {
      liste.push({
        id: "protocole",
        titre: "Protocole",
        rendre: z => z.appendChild(blocTexteEtOriginal("p/" + code, "protocole", p.protocole))
      });
    }
    if (!liste.length) { app.appendChild(h("p", { class: "vide" }, "Page vide.")); return; }
    const actif = liste.find(x => x.id === partie) || liste[0];
    if (liste.length > 1) onglets(liste, actif, `#/p/${code}`);
    else { const z = h("div", { class: "contenu" }); actif.rendre(z); app.appendChild(z); }
    if (cible) {
      const q = document.getElementById("n-" + cible);
      if (q) {
        for (let c = q.closest(".lg-br"); c; c = c.parentElement.closest(".lg-br")) {
          const og = c.closest(".lg-choix")?.querySelector(":scope > .lg-onglets");
          const i = [...c.parentElement.children].indexOf(c);
          if (og && og.children[i]) og.children[i].click();
        }
        q.scrollIntoView({ block: "center" });
        q.classList.add("vise");
      }
    }
  }

  function pageMed(code) {
    const m = M[code];
    document.title = `${code} · ${m.dci}`;
    app.appendChild(h("div", { class: "p-tete" }, `<div class="pt-tx"><h1><span class="code med">${code}</span>${esc(m.dci)} <small>${esc(m.spe)}</small></h1></div>`));
    const z = h("div", { class: "contenu" });
    if (m.protos?.length) z.appendChild(h("section", { class: "bloc protos" }, `<h2>Utilisé dans</h2>${m.protos.filter(c => P[c]).map(lienCode).join("")}`));
    z.appendChild(blocTexteEtOriginal("med/" + code, "fiche", m.fiche));
    app.appendChild(z);
  }

  let etatHorsLigne = "";
  function pagePlus() {
    document.title = "Plus · SDIS 44 – stricte 2024";
    const gens = ORDRE_GEN.filter(c => P[c]);
    app.appendChild(h("div", { class: "contenu accueil" },
      `<h1 class="h-rub">Plus</h1>` +
      `<section class="bloc"><h2>Médicaments</h2><a class="ligne" href="#/medicaments"><span class="code med">M</span><span>Les ${Object.keys(M).length} fiches médicaments</span></a></section>` +
      `<section class="bloc"><h2>Généralités et annexes (PISU 2024)</h2>${gens.map(c => `<a class="ligne" href="#/p/${c}"><span>${esc(P[c].titre)}</span></a>`).join("")}</section>` +
      `<section class="bloc"><h2>Les 2 éditions</h2>` +
        `<p class="petit"><b>SDIS 44 – stricte 2024</b> (édition ouverte) : uniquement le texte, les tableaux, les logigrammes interactifs et les documents du SDIS 44, sans outil ni donnée ajoutés.</p>` +
        `<p class="petit"><b>PISU 44 enrichie</b> : ajoute la barre victime (âge en mois sous 36 mois, poids et contrôle de cohérence), les doses et volumes calculés issus des fiches à côté du texte de référence, le bandeau et journal d’intervention avec suivi des injections, les animations de préparation, l’aide-mémoire, le mémo traumato, les gestes infirmiers, les points à confirmer et le mode d’édition locale.</p>` +
        `<a class="ligne" href="../pisu44/"><span>Ouvrir PISU 44 enrichie</span></a>` +
      `</section>` +
      `<section class="bloc"><h2>Hors ligne</h2><p class="petit hl-etat-plus">${esc(etatHorsLigne || "Le carnet fonctionne hors ligne après la première ouverture.")}</p></section>` +
      `<p class="apropos">Le PDF « PISU 2024 » du SSSM 44 fait foi.</p>`
    ));
  }

  // Recherche tolérante aux fautes et accents (uniquement sur le corpus SDIS)
  const norm = s => (s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/œ/g, "oe").replace(/[^a-z0-9]+/g, " ").trim();
  const texteDe = html => { const d = document.createElement("div"); d.innerHTML = html || ""; return d.textContent; };
  let INDEX = null;
  function indexer() {
    INDEX = [];
    Object.values(P).forEach(p => INDEX.push({
      t: `${p.code} ${p.titre}`,
      c: texteDe((p.fiche || "") + " " + (p.protocole || "")) + " " + (p.logi ? p.logi.nodes.map(n => n.txt).join(" ") : ""),
      href: `#/p/${p.code}`,
      lab: `${estGen(p.code) ? "" : `<span class="code ${classeCode(p.code)}">${p.code}</span>`}${esc(p.titre)}`
    }));
    Object.values(M).forEach(m => INDEX.push({
      t: `${m.code} ${m.dci} ${m.spe}`,
      c: texteDe(m.fiche),
      href: `#/med/${m.code}`,
      lab: `<span class="code med">${m.code}</span>${esc(m.dci)} <small>${esc(m.spe)}</small>`
    }));
    T.fiches.filter(f => f.document).forEach(f => INDEX.push({
      t: `${f.titre} ${f.document || ""}`,
      c: f.motsCles || (f.texte || []).join(" "),
      href: `#/t/${f.id}`,
      lab: `<span class="code tech">T</span>${esc(f.titre)}`
    }));
    INDEX.forEach(x => { x.tn = norm(x.t); x.cn = norm(x.c); x.tw = x.tn.split(" "); x.cw = [...new Set(x.cn.split(" "))]; });
  }
  function dist(a, b, max) {
    if (Math.abs(a.length - b.length) > max) return max + 1;
    let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
      const cur = [i];
      let best = i;
      for (let j = 1; j <= b.length; j++) {
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        best = Math.min(best, cur[j]);
      }
      if (best > max) return max + 1;
      prev = cur;
    }
    return prev[b.length];
  }
  function scoreMot(q, mots) {
    let s = 0;
    for (const w of mots) {
      if (w === q) return 3;
      if (w.startsWith(q)) s = Math.max(s, 2.5);
      else if (q.length >= 3 && w.includes(q)) s = Math.max(s, 1.6);
      else if (q.length >= 4) {
        const d = dist(q, w.slice(0, q.length + 1), 2);
        if (d <= (q.length >= 7 ? 2 : 1)) s = Math.max(s, 1.2);
      }
    }
    return s;
  }
  function chercher(q) {
    if (!INDEX) indexer();
    const mots = norm(q).split(" ").filter(Boolean);
    if (!mots.length) return [];
    return INDEX.map(x => {
      let tot = 0;
      for (const m of mots) {
        const s = Math.max(scoreMot(m, x.tw) * 3, scoreMot(m, x.cw));
        if (!s) return null;
        tot += s;
      }
      let extrait = "";
      if (!mots.every(m => scoreMot(m, x.tw))) {
        const i = x.cn.indexOf(mots[0].slice(0, 4));
        if (i >= 0) extrait = x.cn.slice(Math.max(0, i - 30), i + 70);
      }
      return { x, tot, extrait };
    }).filter(Boolean).sort((a, b) => b.tot - a.tot).slice(0, 15);
  }

  const rq = $("#q"), rres = $("#res");
  function fermerRecherche() { rq.value = ""; rres.textContent = ""; rres.hidden = true; rq.blur(); }
  rq.addEventListener("input", () => {
    rres.textContent = "";
    if (!rq.value.trim()) { rres.hidden = true; return; }
    rres.hidden = false;
    const r = chercher(rq.value);
    if (!r.length) { rres.appendChild(h("li", { class: "vide" }, "Rien trouvé.")); return; }
    r.forEach(({ x, extrait }) => {
      const li = h("li");
      const a = h("a", { href: x.href }, `<span>${x.lab}${extrait ? `<small class="ext">… ${esc(extrait)} …</small>` : ""}</span>`);
      a.onclick = fermerRecherche;
      li.appendChild(a);
      rres.appendChild(li);
    });
  });
  rq.addEventListener("keydown", e => {
    if (e.key === "Escape") fermerRecherche();
    if (e.key === "Enter") { const a = $("a", rres); if (a) { location.hash = a.getAttribute("href"); fermerRecherche(); } }
  });

  // Barre de rubriques du bas
  const RUB = [
    { id: "protocoles", href: "#/", lab: "Protocoles", ic: '<path d="M5 4h11l3 3v13H5z"/><path d="M8 10h8M8 14h8M8 18h5"/>' },
    { id: "sso", href: "#/sso", lab: "SSO", ic: '<path d="M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6z"/><path d="M12 8.5v7M8.5 12h7"/>' },
    { id: "techniques", href: "#/techniques", lab: "Techniques", ic: '<path d="M14 6l4 4-9 9H5v-4z"/><path d="M12.5 7.5l4 4"/>' },
    { id: "plus", href: "#/plus", lab: "Plus", ic: '<circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/>' }
  ];
  const bas = h("nav", { class: "bas", "aria-label": "Rubriques" }, RUB.map(r => `<a href="${r.href}" data-r="${r.id}"><svg viewBox="0 0 24 24" aria-hidden="true">${r.ic}</svg><span>${r.lab}</span></a>`).join(""));
  document.body.appendChild(bas);

  function rubrique(r) {
    if (/^#\/(med\/|medicaments)/.test(r)) return "plus";
    if (r === "#/sso") return "sso";
    if (/^#\/(t\/|techniques)/.test(r)) return "techniques";
    if (/^#\/(plus|reste)/.test(r)) return "plus";
    const m = r.match(/^#\/p\/([^/]+)/);
    if (m && /SSO$/.test(m[1])) return "sso";
    if (m && estGen(m[1])) return "plus";
    return "protocoles";
  }

  function route() {
    const r = decodeURIComponent(location.hash || "#/");
    app.textContent = "";
    window.scrollTo(0, 0);
    const rub = rubrique(r);
    bas.querySelectorAll("a").forEach(a => a.setAttribute("aria-current", String(a.dataset.r === rub)));
    const home = /^#\/?(adultes|enfants|medicaments|techniques|plus|reste|sso)?$/.test(r);
    $("#accueil").hidden = home;
    let m;
    if ((m = r.match(/^#\/p\/([^/]+)(?:\/([a-z]+))?(?:\/(.+))?$/)) && P[m[1]]) pageProto(m[1], m[2], m[3]);
    else if ((m = r.match(/^#\/med\/(M\d+)$/)) && M[m[1]]) pageMed(m[1]);
    else if ((m = r.match(/^#\/t\/([a-z0-9-]+)$/)) && TECH[m[1]]?.document) pageTech(m[1]);
    else if (r === "#/medicaments") pageMedicaments();
    else if (r === "#/sso") pageSSO();
    else if (r === "#/techniques") pageTechniques();
    else if (/^#\/(plus|reste)$/.test(r)) pagePlus();
    else pageProtocoles((r.match(/^#\/(adultes|enfants)$/) || [])[1]);
    const pc = (r.match(/^#\/p\/([^/]+)/) || [])[1];
    document.body.classList.toggle("peds", /^[1-9]E$/.test(pc || "") || r === "#/enfants");
  }

  window.addEventListener("hashchange", route);
  window.addEventListener("beforeinstallprompt", e => {
    e.preventDefault();
    installer = e;
    if (rubrique(decodeURIComponent(location.hash || "#/")) === "protocoles" && !/^#\/p\//.test(location.hash)) route();
  });
  if (/^https?:$/.test(location.protocol)) document.head.appendChild(h("link", { rel: "manifest", href: "app.webmanifest" }));

  // Indicateur discret de téléchargement hors ligne : fine jauge sous la barre du haut (aucune bulle flottante)
  const jauge = h("div", { class: "hl-jauge", "aria-hidden": "true", hidden: "" }, '<span class="hl-jauge-barre"></span>');
  document.querySelector(".barre").appendChild(jauge);
  const hlMaj = h("div", { class: "hl-maj", role: "status", hidden: "" });
  document.querySelector(".barre").after(hlMaj);
  const majEtatPlus = () => { const el = $(".hl-etat-plus"); if (el && etatHorsLigne) el.textContent = etatHorsLigne; };

  if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")) {
    let majPrete = false;
    const verifier = () => navigator.serviceWorker.ready.then(r => { if (navigator.onLine && r.active) r.active.postMessage("verifier"); });
    navigator.serviceWorker.register("sw.js").then(verifier);
    window.addEventListener("online", verifier);
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") verifier(); });
    navigator.serviceWorker.addEventListener("message", e => {
      const d = e.data || {};
      if (majPrete) return;
      if (d.type === "progres") {
        etatHorsLigne = `Téléchargement pour le hors ligne : ${d.fait} / ${d.total}`;
        majEtatPlus();
        jauge.hidden = false;
        $(".hl-jauge-barre", jauge).style.width = `${Math.min(100, Math.round((d.fait / Math.max(1, d.total)) * 100))}%`;
      } else if (d.type === "etat" && d.nouveau) {
        majPrete = true;
        jauge.hidden = true;
        const b = h("button", { class: "b", type: "button" }, "Recharger");
        b.onclick = () => location.reload();
        hlMaj.textContent = "Nouvelle version téléchargée. ";
        hlMaj.appendChild(b);
        hlMaj.hidden = false;
      } else if (d.type === "etat") {
        jauge.hidden = true;
        etatHorsLigne = "Carnet disponible hors ligne.";
        majEtatPlus();
      } else if (d.type === "erreur") {
        jauge.hidden = true;
      }
    });
  }

  route();
})();
