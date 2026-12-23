# Projet : Briefing Personnel (Édition éphémère)

## 1. Vision & positionnement

- **Promesse :** Passer d'une boîte de réception d'articles anxiogène à une édition de journal éphémère, lisible en 3 minutes.
- **Différenciation :**
  - **Zéro compteur d'articles non lus** et aucun backlog infini.
  - **La synthèse avant la liste :** plusieurs sources traitant du même fait sont fusionnées en une seule carte (`1` à `5` cartes max par sujet, `2` à `3` puces courtes + un bouton `+` pour approfondir).
  - **Actualisation à la demande :** cliquer sur *Actualiser* remplace l'édition en cours par une nouvelle synthèse fraîche (l'ancienne est archivée dans l'historique).

## 2. Fonctionnalités clés (V1)

- **Modèle BYO-Sources :** l'utilisateur branche ses propres sources publiques (flux RSS/Atom, blogs, dépôts GitHub).
- **Bonus GitHub Releases :** toute URL `github.com/{owner}/{repo}` est automatiquement convertie en `https://github.com/{owner}/{repo}/releases.atom` afin de traduire les changelogs techniques en résumés humains.
- **Gestion propre des paywalls :** aucun contournement côté serveur. Le titre et le chapô du flux RSS servent de signal (badge 🔒), fusionnés avec les sources ouvertes traitant du même sujet, avec un lien vers l'article officiel.
- **Découverte de sources :** recherche et proposition de sources publiques valides via recherche web / Grounding, avec validation manuelle par l'utilisateur.
- **Partage façon « playlist de veille » :** un sujet marqué public (`is_public = true` + `slug`) est accessible en lecture seule et clonable par un visiteur dans son propre espace, **sans** possibilité de déclencher une actualisation IA (coût API nul sur les pages partagées).
- **Hors périmètre :** fonctionnalités de réseau social (commentaires, likes, DM, modération), contournement de paywall, compteurs de non-lus.

## 3. Stack technique

- **Backend :** Python 3.12+, FastAPI, Uvicorn (async).
- **Base de données :** SQLite en mode `WAL` via SQLModel ou SQLAlchemy.
- **Parsing & nettoyage :**
  - `httpx` (async, en-têtes conditionnels `ETag` / `If-Modified-Since`)
  - `feedparser` (RSS / Atom / GitHub Releases)
  - `trafilatura` (extraction du texte brut)
- **IA & JSON structuré :** SDK officiel `google-genai` (modèle rapide type Gemini Flash) + schémas Pydantic stricts (`BriefingOutput`).
- **Frontend :** interface minimaliste façon journal (SPA légère React/Vite, SvelteKit ou Vue + Tailwind CSS, ou Jinja2 + HTMX — choix à confirmer avant le frontend).
- **Déploiement :** Docker Compose + Caddy (HTTPS automatique) sur un petit VPS.

## 4. Optimisations & maîtrise des coûts API

- **Stale-While-Revalidate :** l'ouverture de l'application affiche instantanément le dernier briefing enregistré en base.
- **Cache partagé des sources :** une même URL publique n'est téléchargée qu'une seule fois (`etag`, `last_modified`, `last_fetched_at`).
- **Incrémental strict :** aucun appel au LLM si le serveur renvoie `304 Not Modified` ou s'il n'y a aucun nouvel item.
- **Troncature agressive :** texte extrait par `trafilatura` tronqué à ~1 200 caractères par item avant envoi à Gemini.
- **Streaming SSE :** actualisation exécutée uniquement sur l'onglet actif, avec affichage progressif des cartes.
- **Pages publiques à coût nul :** aucune route publique/partagée ne déclenche de fetch ni d'appel Gemini.

## 5. Modèle de données

| Table | Colonnes | Notes |
| --- | --- | --- |
| `themes` | `id`, `name`, `slug` (unique), `is_public` (bool), `position`, `created_at` | Thème éditorial regroupant plusieurs sous-thèmes en édition composée (aucun appel LLM propre). |
| `topics` | `id`, `name`, `slug` (unique), `is_public` (bool), `theme_id` (FK nullable `ON DELETE SET NULL`), `position`, `max_cards` (`1..5`), `created_at` | Sujet indépendant (`5` cartes par défaut) ou sous-thème (`3` cartes par défaut) ; accessible/clonable publiquement si `is_public = true` (et thème parent public le cas échéant). |
| `sources` | `id`, `url` (unique), `type` (`rss` \| `github_release`), `title`, `last_error`, `last_error_at` | Identité partagée et état de santé global par URL (les sources orphelines sont purgées automatiquement). |
| `topic_sources` | `topic_id` (FK), `source_id` (FK), `is_private` (bool), `etag`, `last_modified`, `last_fetched_at` | Liaison N-N sujet ↔ source (`is_private` masque le flux dans la playlist/clonage public) et cache HTTP conditionnel isolé par sujet. |
| `briefings` | `id`, `topic_id` (FK), `overview`, `cards_json`, `seen_urls_json`, `reading_time_min`, `created_at` | Éditions stockées (la plus récente = édition en cours, rétention automatique des 30 dernières éditions par sujet). |

## 6. Architecture cible du backend

```text
backend/
├── pyproject.toml (ou requirements.txt)
├── tests/
└── app/
    ├── main.py              # Point d'entrée FastAPI, lifespan (init DB), CORS, /health
    ├── config.py            # Configuration typée (pydantic-settings, .env)
    ├── database.py          # Engine SQLite (WAL), gestion des sessions
    ├── models.py            # Modèles ORM (topics, sources, topic_sources, briefings)
    ├── schemas.py           # Schémas Pydantic API & BriefingOutput
    ├── services/
    │   ├── discoverer.py    # Découverte de sources via Gemini + Grounding
    │   ├── fetcher.py       # Détection GitHub, httpx + ETag, feedparser, trafilatura
    │   └── summarizer.py    # SDK google-genai + sortie structurée BriefingOutput
    └── routers/
        ├── topics.py        # CRUD sujets/sous-thèmes, réordonnancement + sources
        ├── themes.py        # CRUD thèmes, édition composée SWR + partage/clonage public
        ├── briefings.py     # Lecture cache SWR + historique + refresh SSE + sujet public
        └── models.py        # Découverte, sélection et suivi local des modèles Gemini
```

## 7. Feuille de route incrémentale

1. **Socle backend (Prompt 1)** : structure `backend/app/`, config, SQLite WAL, modèles (4 tables), schémas Pydantic, routes de base `topics` / lecture cache `briefings`, `/health`, tests initiaux.
2. **Pipeline de collecte (`fetcher.py`)** : normalisation GitHub → `releases.atom`, requêtes conditionnelles `ETag` / `If-Modified-Since`, parsing `feedparser`, extraction `trafilatura`, gestion paywall (badge 🔒), troncature ~1 200 caractères.
3. **Synthèse IA & streaming SSE (`summarizer.py` + `briefings.py`)** : intégration `google-genai` avec `BriefingOutput`, court-circuit incrémental strict, stream SSE des cartes.
4. **Découverte & partage public (V1)** : recherche/proposition de sources validées manuellement, endpoint lecture seule par `slug` et clonage vers un nouveau sujet.
5. **Frontend minimaliste** : lecture en 3 minutes, cartes extensibles (`+`), badge 🔒, refresh SSE, vue historique, page publique partagée.
6. **Déploiement** : `Dockerfile`, `docker-compose.yml`, `Caddyfile` (HTTPS auto) et procédure de sauvegarde SQLite.
