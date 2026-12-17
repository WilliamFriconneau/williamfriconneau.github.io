const choixExplicite = new URLSearchParams(location.search).has("choix");
if (location.pathname.endsWith("/actuelle.html")) {
  // Durant une mise à jour, l'ancien service worker sert encore index.html
  // pour les navigations. La requête de fichier reste adressée à actuelle.html.
  fetch(location.pathname).then(async rep => {
    if (!rep.ok) throw new Error("Édition actuelle indisponible");
    const html = await rep.text();
    if (!new DOMParser().parseFromString(html, "text/html").querySelector("#app")) throw new Error("Édition actuelle indisponible");
    document.open();
    document.write(html);
    document.close();
  }).catch(() => {
    const message = document.createElement("p");
    message.textContent = "La mise à jour de l’édition actuelle est en cours. Rechargez cette page.";
    document.querySelector("main").prepend(message);
  });
} else if (!choixExplicite && (location.hash || matchMedia("(display-mode: standalone)").matches || navigator.standalone)) {
  location.replace("./actuelle.html" + location.hash);
}
if ("serviceWorker" in navigator && /^https?:$/.test(location.protocol)) {
  navigator.serviceWorker.register("./sw.js").then(reg => {
    reg.active?.postMessage("verifier");
  }).catch(console.error);
}
