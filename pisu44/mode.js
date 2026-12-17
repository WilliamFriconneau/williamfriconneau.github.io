(() => {
  const bascule = document.querySelector("[data-mode]");
  if (!bascule) return;
  const destination = bascule.dataset.mode;
  const racine = new URL(`../${destination}/`, location.href);
  const cle = "pisu-edition-reprise";
  const message = document.querySelector(".mode-message");
  const afficher = txt => { if (message) { message.textContent = txt; message.hidden = !txt; } };
  const page = hash => hash.split("/").slice(1, 3).join("/");
  const familiere = hash => /^(#\/(adultes|enfants|sso|medicaments|techniques|plus|reste)?\/?|)$/.test(hash);

  function correspondance(hash) {
    if (destination !== "sdis44") {
      return { hash: hash || "#/" };
    }
    const catalogue = window.PISU_ORIGINAL;
    const fiches = window.PISU_TECH?.fiches;
    const id = page(hash);
    if (id === "p/00-preface" || id === "p/BIBLIO") {
      return { hash: "#/plus", avis: "Cette page est propre à l’édition enrichie. Vous êtes dans l’édition stricte 2024." };
    }
    if (catalogue?.[id] || /^p\/(GEN-|ANNEXE-)/.test(id)) {
      const [, , , partie] = hash.split("/");
      if (!partie || ["fiche", "logi", "protocole"].includes(partie)) {
        const avis = document.querySelector(".cst:not([hidden])") ? "Le panneau des constantes est propre à l’édition enrichie." : "";
        return { hash, avis };
      }
      return { hash: `#/${id}`, avis: "Cette section est propre à l’édition enrichie." };
    }
    if (id.startsWith("med/M")) return { hash: `#/${id}` };
    if (id.startsWith("t/") && fiches?.some(f => `t/${f.id}` === id && f.document)) return { hash };
    if (familiere(hash)) return { hash: hash || "#/" };
    const precedent = history.state?.retourProtocole?.code;
    return {
      hash: precedent && catalogue?.["p/" + precedent] ? `#/p/${precedent}` : "#/",
      avis: "Cette page est propre à l’édition enrichie. Vous êtes dans l’édition stricte 2024."
    };
  }
  function cible() { return correspondance(location.hash); }
  function majLien() { bascule.href = new URL(cible().hash, racine).href; }
  majLien();
  addEventListener("hashchange", majLien);

  async function disponible() {
    const reg = await navigator.serviceWorker.getRegistration(racine);
    if (!reg?.active || reg.scope !== racine.href) return false;
    return !!(await (await caches.open(destination + "-etat")).match(new URL("actif", racine)));
  }
  if ("serviceWorker" in navigator && navigator.onLine && /^https?:$/.test(location.protocol)) {
    disponible().then(ok => { if (!ok) return navigator.serviceWorker.register(new URL("sw.js", racine), { scope: racine.href }); }).catch(() => {});
  }

  bascule.addEventListener("click", async e => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    if (!navigator.onLine && (!("serviceWorker" in navigator) || !await disponible().catch(() => false))) {
      afficher("Ouvrez cette édition avec une connexion pour pouvoir y revenir hors ligne.");
      return;
    }
    const { hash, avis } = cible();
    const url = new URL(hash, racine);
    const max = document.documentElement.scrollHeight - innerHeight;
    let memoire = {};
    try { memoire = JSON.parse(sessionStorage.getItem(cle)) || {}; } catch (_) {}
    memoire.positions ||= {};
    memoire.positions[location.pathname + location.hash] = scrollY;
    memoire.arrivee = { url: url.pathname + url.hash, ratio: max > 0 ? scrollY / max : 0, avis };
    try { sessionStorage.setItem(cle, JSON.stringify(memoire)); } catch (_) {}
    location.assign(url.href);
  });

  try {
    const memoire = JSON.parse(sessionStorage.getItem(cle));
    const identifiant = location.pathname + location.hash;
    if (memoire?.arrivee?.url === identifiant) {
      const { avis, ratio } = memoire.arrivee;
      delete memoire.arrivee;
      sessionStorage.setItem(cle, JSON.stringify(memoire));
      if (avis) afficher(avis);
      requestAnimationFrame(() => requestAnimationFrame(() => {
        if (identifiant !== location.pathname + location.hash) return;
        const max = Math.max(0, document.documentElement.scrollHeight - innerHeight);
        scrollTo({ top: avis ? 0 : memoire.positions[identifiant] ?? max * ratio, behavior: "instant" });
      }));
    }
  } catch (_) {}
})();
