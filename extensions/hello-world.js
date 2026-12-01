export default {
  manifest: {
    id: "hello-world",
    name: "Hello World",
    version: "1.0.0",
    description: "Exemple d’extension avec un panneau, une route API et un thème.",
    permissions: ["api:routes", "ui:panels", "ui:themes"],
    themes: [{
      id: "forest",
      name: "Forêt",
      colors: {
        background: "#0b1510",
        foreground: "#edf7ef",
        accent: "#76e0a0",
        muted: "#9bb5a0",
        line: "#294434"
      }
    }],
    panels: [{
      id: "greeting",
      title: "Exemple",
      description: "Vérifie que les extensions et leurs routes API fonctionnent.",
      actions: [{ id: "hello", label: "Dire bonjour", method: "GET", route: "hello" }]
    }]
  },
  register({ registerRoute }) {
    registerRoute("get", "hello", (_request, response) => {
      response.json({ message: "Bonjour depuis l’extension Hello World !" });
    });
  }
};
