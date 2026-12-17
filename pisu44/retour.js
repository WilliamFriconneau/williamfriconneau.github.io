(() => {
  history.scrollRestoration = "manual";
  const code = hash => /^#\/p\/([A-Za-z0-9-]+)(?:\/|$)/.exec(hash)?.[1];
  let enAttente = null;
  let restoration = 0;

  document.addEventListener("click", e => {
    const lien = e.target.closest("a[href]");
    if (!lien || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || lien.target) return;
    if (e.target.closest(".recherche, .rech-res, #res, [role=search]")) return;
    const origine = location.hash;
    const protocole = code(origine);
    const cible = lien.getAttribute("href");
    if (!protocole || !/^#\/(med|t|p)\//.test(cible) || code(cible) === protocole) return;
    history.replaceState({ ...history.state, repriseProtocole: { hash: origine, y: scrollY } }, "");
    enAttente = { hash: cible, protocole };
  }, true);

  const maj = () => {
    const { hash } = location;
    if (enAttente?.hash === hash) {
      history.replaceState({ ...history.state, retourProtocole: { hash, code: enAttente.protocole } }, "");
    }
    enAttente = null;
    document.querySelector(".retour-protocole")?.remove();
    const retour = history.state?.retourProtocole;
    if (retour?.hash === hash) {
      const bouton = document.createElement("button");
      bouton.className = "retour-protocole";
      bouton.type = "button";
      bouton.textContent = `← Retour au protocole ${retour.code}`;
      bouton.onclick = () => history.back();
      document.querySelector("#app")?.before(bouton);
    }
    const reprise = history.state?.repriseProtocole;
    const numero = ++restoration;
    if (reprise?.hash === hash) requestAnimationFrame(() => requestAnimationFrame(() => {
      if (numero === restoration && location.hash === hash) scrollTo({ top: reprise.y, behavior: "instant" });
    }));
  };

  window.addEventListener("hashchange", maj);
  window.addEventListener("DOMContentLoaded", maj);
})();
