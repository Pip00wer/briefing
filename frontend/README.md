# Briefing Personnel — Frontend

Interface éditoriale minimaliste façon journal (React + TypeScript + Vite + Tailwind CSS).

## Développement local

1. Copier `.env.example` vers `.env` si besoin (`VITE_API_URL` vide par défaut, le proxy Vite redirige `/api` vers `http://127.0.0.1:8000`).
2. Installer les dépendances et lancer le serveur de développement :

```bash
npm install
npm run dev
```

## Vérifications & build

```bash
npm run lint
npm test
npm run build
```
