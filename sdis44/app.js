(() => {
  const app = document.querySelector("#app");
  const docs = window.SDIS_DOCUMENTS;
  const theme = document.querySelector("#theme");
  const themes = ["auto", "light", "dark"];
  const icones = { auto: "◐", light: "☀", dark: "☾" };
  const noms = { auto: "celui du système", light: "clair", dark: "sombre" };
  let choixTheme = "auto";
  try { choixTheme = localStorage.getItem("pisu-theme") || "auto"; } catch (_) {}
  if (!themes.includes(choixTheme)) choixTheme = "auto";
  function afficherTheme() {
    document.documentElement.dataset.theme = choixTheme;
    theme.textContent = icones[choixTheme];
    theme.setAttribute("aria-label", `Thème : ${noms[choixTheme]}. Toucher pour changer.`);
  }
  theme.onclick = () => {
    choixTheme = themes[(themes.indexOf(choixTheme) + 1) % themes.length];
    try { localStorage.setItem("pisu-theme", choixTheme); } catch (_) {}
    afficherTheme();
  };
  afficherTheme();
  const types = { p: "Protocoles", med: "Médicaments", t: "Fiches techniques" };
  const labels = { fiche: "Fiche", logi: "Logigramme", protocole: "Protocole" };
  const ajouter = (parent, tag, texte, attrs = {}) => {
    const n = document.createElement(tag);
    if (texte) n.textContent = texte;
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    parent.append(n);
    return n;
  };
  const normaliser = s => s.toLowerCase().normalize("NFD").replace(/\p{Diacritic}/gu, "");
  function sommaire(type) {
    ajouter(app, "h1", "Documents du SDIS 44");
    const nav = ajouter(app, "nav", "", { "aria-label": "Documents" });
    for (const [id, label] of Object.entries(types)) {
      ajouter(nav, "a", label, { href: `#/${id}`, ...(type === id ? { "aria-current": "page" } : {}) });
    }
    const label = ajouter(app, "label", "Chercher dans les documents", { for: "recherche" });
    const champ = ajouter(app, "input", "", { type: "search", id: label.htmlFor, autocomplete: "off" });
    const liste = ajouter(app, "ul");
    function resultats() {
      liste.replaceChildren();
      const mots = normaliser(champ.value.trim()).split(/\s+/).filter(Boolean);
      for (const [id, d] of Object.entries(docs)) {
        const [t, code] = id.split("/");
        if (type && t !== type) continue;
        const texte = normaliser(`${code} ${d.titre} ${d.recherche}`);
        if (!mots.every(m => texte.includes(m))) continue;
        const li = ajouter(liste, "li");
        ajouter(li, "a", (t === "t" || code.includes("-") ? "" : `${code} · `) + d.titre, { href: `#/${id}` });
      }
      if (!liste.childElementCount) ajouter(liste, "li", "Aucun document trouvé.");
    }
    champ.oninput = resultats;
    resultats();
  }
  function pageImage(chemin, description, carnet = false) {
    const figure = ajouter(app, "figure");
    const lien = ajouter(figure, "a", "", { href: chemin, target: "_blank", rel: "noopener" });
    ajouter(lien, "img", "", { src: chemin, alt: description, ...(carnet ? { width: 993, height: 1404 } : {}) });
    ajouter(figure, "figcaption", description);
  }
  function documentSDIS(id, partie) {
    const d = docs[id];
    ajouter(app, "h1", d.titre);
    const onglets = Object.keys(d.groupes);
    if (!onglets.includes(partie)) partie = onglets[0];
    if (onglets.length > 1) {
      const nav = ajouter(app, "nav", "", { "aria-label": "Parties du document" });
      for (const cle of onglets) ajouter(nav, "a", labels[cle], { href: `#/${id}/${cle}`, ...(cle === partie ? { "aria-current": "page" } : {}) });
    }
    if (d.meds?.length && id.startsWith("p/")) {
      const liens = ajouter(app, "nav", "", { "aria-label": "Médicaments cités" });
      for (const code of d.meds) if (docs["med/" + code]) ajouter(liens, "a", code + " · " + docs["med/" + code].titre, { href: "#/med/" + code });
    }
    if (d.document) ajouter(app, "p", d.document);
    for (const { page, fichier } of d.groupes[partie]) pageImage(fichier, "PISU 2024, page " + page, true);
    d.pages?.forEach((f, i) => pageImage("techniques/" + f, "Page " + (i + 1)));
    let liste = null;
    for (const b of d.blocs || []) {
      if (b.t !== "li") liste = null;
      if (b.t === "img") pageImage("techniques/" + b.f, "Illustration du document");
      else if (b.t === "table") {
        const table = ajouter(app, "table");
        for (const ligne of b.l) {
          const tr = ajouter(table, "tr");
          for (const c of ligne) ajouter(tr, "td", c);
        }
      } else if (b.t === "li") {
        liste ??= ajouter(app, "ul");
        ajouter(liste, "li", b.x);
      } else ajouter(app, b.t === "h" ? "h2" : "p", b.x);
    }
  }
  function afficher() {
    const [type, code, partie] = location.hash.slice(2).split("/");
    const id = type + "/" + code;
    app.replaceChildren();
    scrollTo(0, 0);
    if (docs[id]) documentSDIS(id, partie);
    else sommaire(types[type] ? type : "");
  }
  afficher();
  addEventListener("hashchange", afficher);
  if ("serviceWorker" in navigator && /^https?:$/.test(location.protocol)) {
    navigator.serviceWorker.register("./sw.js").then(reg => {
      reg.active?.postMessage("verifier");
    }).catch(console.error);
  }
})();
