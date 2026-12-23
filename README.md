# Briefing Personnel

Une édition de journal éphémère, lisible en 3 minutes, générée à partir de vos propres sources publiques.

Fini la boîte de réception d'articles et les compteurs de non-lus : Briefing fusionne plusieurs sources traitant du même fait en une seule carte synthétique, puis archive l'édition précédente dans un historique.

## Sommaire

- [Fonctionnalités](#fonctionnalités)
- [Stack technique](#stack-technique)
- [Architecture](#architecture)
- [Démarrage rapide (local)](#démarrage-rapide-local)
- [Déploiement Docker](#déploiement-docker)
- [Variables d'environnement](#variables-denvironnement)
- [API](#api)
- [Tests & qualité](#tests--qualité)
- [Documentation](#documentation)

## Fonctionnalités

- **BYO-Sources** : branchez vos propres flux RSS/Atom, blogs, dépôts GitHub ou sujets par mot-clé (Google News RSS FR/EN).
- **Découverte assistée** : recherchez et attachez en un clic des flux publics pertinents via Gemini avec Grounding (recherche web).
- **Bonus GitHub Releases** : toute URL `github.com/{owner}/{repo}` est convertie en `releases.atom` pour résumer les changelogs en langage humain.
- **Synthèse avant la liste** : 1 à 5 cartes par sujet, chacune avec 2 à 3 puces courtes et un détail extensible.
- **Paywalls respectés** : aucun contournement serveur. Le titre et le chapô RSS servent de signal (badge 🔒), fusionnés avec les sources ouvertes.
- **Actualisation à la demande** : remplace l'édition courante et archive l'ancienne.
- **Partage lecture seule** : un sujet public (`is_public = true` + `slug`) est consultable et clonable, sans jamais déclencher de fetch ni d'appel IA (coût API nul).
- **Zéro réseau social** : pas de commentaires, likes, DM ni modération.

### Optimisations de coût

- **Stale-While-Revalidate** : l'ouverture affiche instantanément le dernier briefing en base.
- **Cache HTTP partagé** : une URL n'est téléchargée qu'une fois grâce à `ETag` / `If-Modified-Since`.
- **Incrémental strict** : aucun appel LLM si la source répond `304 Not Modified` ou sans nouvel item.
- **Troncature agressive** : ~1 200 caractères par item avant envoi au LLM.
- **Streaming SSE** : actualisation sur l'onglet actif uniquement, cartes affichées au fur et à mesure.

## Stack technique

| Couche | Technologie |
| --- | --- |
| Backend | Python 3.12+, FastAPI, Uvicorn (async) |
| Base de données | SQLite en mode `WAL` via SQLModel |
| Collecte | `httpx` (async), `feedparser`, `trafilatura` |
| IA | SDK officiel `google-genai` (Gemini Flash) + schémas Pydantic stricts |
| Frontend | React 19 + TypeScript + Vite + Tailwind CSS 4 |
| Déploiement | Docker Compose + Caddy (HTTPS automatique) |
| Qualité | `pytest`, `ruff`, `vitest`, `eslint` |

## Architecture

```text
briefing/
├── backend/
│   ├── app/
│   │   ├── main.py            # Entrée FastAPI, lifespan, CORS, /health
│   │   ├── config.py          # Configuration typée (pydantic-settings)
│   │   ├── database.py        # Engine SQLite WAL + sessions
│   │   ├── models.py          # Tables ORM (themes, topics, sources, briefings, ai_*)
│   │   ├── schemas.py         # Schémas API + BriefingOutput
│   │   ├── utils.py           # Slugs et normalisation d'URL
│   │   ├── services/
│   │   │   ├── ai_models.py   # Catalogue et télémétrie locale des modèles Gemini
│   │   │   ├── discoverer.py  # Découverte de sources via Gemini Grounding
│   │   │   ├── fetcher.py     # Fetch SSRF-safe, ETag, parsing, paywall
│   │   │   └── summarizer.py  # Gemini + sortie structurée (plafond dynamique 1..5 cartes)
│   │   └── routers/
│   │       ├── topics.py      # CRUD sujets/sous-thèmes, réordonnancement + sources
│   │       ├── themes.py      # CRUD thèmes, édition composée + partage/clonage public
│   │       ├── briefings.py   # Cache SWR, historique, refresh SSE, public
│   │       └── models.py      # Sélection primary/fallback Gemini et limites locales
│   ├── tests/                 # Tests pytest hors-ligne
│   ├── Dockerfile
│   └── pyproject.toml
├── frontend/
│   ├── src/
│   │   ├── components/        # Cartes, historique, sources, page publique
│   │   ├── lib/               # Client API, SSE, garde-fous sécurité
│   │   └── types/             # Types TypeScript de l'API
│   ├── package.json
│   └── vite.config.ts         # Proxy /api et /health vers le backend
├── docker-compose.yml         # backend + Caddy
├── Caddyfile                  # Reverse proxy HTTPS
├── .env.example               # Variables pour Docker
└── PROJECT.md                 # Vision produit détaillée
```

### Modèle de données

| Table | Rôle |
| --- | --- |
| `themes` | Thème éditorial regroupant plusieurs sous-thèmes en édition composée (`slug` unique, `is_public`, `position`). |
| `topics` | Sujet indépendant ou sous-thème (`theme_id`, `position`, `max_cards` `1..5`, `slug` unique, `is_public`). |
| `sources` | Identité partagée par URL et état de santé (`url` unique, `last_error`, `last_error_at` ; purge automatique des orphelines). |
| `topic_sources` | Liaison N-N sujet ↔ source (`is_private`, cache HTTP conditionnel `etag` / `last_modified` / `last_fetched_at` isolé par sujet). |
| `briefings` | Éditions stockées (la plus récente = édition courante, rétention automatique des 30 dernières éditions par sujet). |

## Démarrage rapide (local)

Prérequis : Python ≥ 3.12 et, de préférence, [`uv`](https://docs.astral.sh/uv/).

```bash
cd backend
cp .env.example .env          # renseigner GEMINI_API_KEY pour la synthèse

uv venv && source .venv/bin/activate
uv pip install -e ".[dev]"

uvicorn app.main:app --reload --host 127.0.0.1 --port 8000
```

- Santé : `curl -s http://127.0.0.1:8000/health`
- Documentation OpenAPI : <http://127.0.0.1:8000/docs>

Sans `uv` :

```bash
python3 -m venv .venv && source .venv/bin/activate
pip install -e ".[dev]"
```

### Frontend

Dans un second terminal :

```bash
cd frontend
cp .env.example .env    # VITE_API_URL vide : le proxy Vite cible 127.0.0.1:8000
npm install
npm run dev             # http://localhost:5173
```

## Déploiement Docker

```bash
cp .env.example .env          # DOMAIN, CORS_ORIGINS, GEMINI_API_KEY, etc.

docker compose config         # valider la configuration
docker compose up -d --build  # backend + Caddy (HTTPS auto)
docker compose logs --tail=50 backend caddy
curl -fsS "https://${DOMAIN}/health"
```

Caddy obtient automatiquement un certificat ACME : le domaine doit pointer vers le VPS et les ports `80`/`443` doivent être ouverts. La base SQLite vit dans le volume persistant `briefing_data` (`/app/data`).

> Par sécurité, [`docker-compose.yml`](docker-compose.yml) lie les ports `80`/`443` sur `127.0.0.1` uniquement par défaut.

### Accès privé via Tailscale (zéro port exposé)

Pour accéder à Briefing depuis votre téléphone (en local sur Mac) ou sur un futur serveur **sans ouvrir aucun port**, utilisez l'override sidecar [`docker-compose.tailscale.yml`](docker-compose.tailscale.yml) :

```bash
docker compose -f docker-compose.yml -f docker-compose.tailscale.yml up -d --build
```

Suivez la procédure complète (activation HTTPS MagicDNS, `BASIC_AUTH_HASH` obligatoire sans bypass `localhost`, ACL de moindre privilège et migration serveur) dans [`docs/TAILSCALE.md`](docs/TAILSCALE.md).

### Protection d'un VPS public (`basic_auth`)

Sur tout domaine autre que `localhost` / `127.0.0.1`, [`Caddyfile`](Caddyfile) protège automatiquement l'interface principale et toutes les routes d'écriture ou de gestion (`/api/topics*`, `refresh`, **`POST /api/public/{slug}/clone`**, etc.) par authentification HTTP Basic, tout en laissant accessibles sans mot de passe la lecture seule des pages partagées (`/p/*`, `GET`/`HEAD` `/api/public/*`), les assets (`/assets/*`) et `/health`. En développement local sur `localhost`, l'authentification reste inactive pour ne pas bloquer le workflow.

> **Pourquoi `POST /api/public/{slug}/clone` reste protégé :** Briefing Personnel est une instance mono-utilisateur (sans comptes visiteurs distincts). Laisser le clonage ouvert sans authentification permettrait à n'importe quel visiteur anonyme d'écrire des sujets dans la base SQLite du propriétaire. Sur un VPS public, seul le propriétaire authentifié peut cloner un sujet dans son espace (et y être redirigé).

Pour activer la protection en production, générez un hash bcrypt avec Caddy puis renseignez `.env` (entourez le hash de **guillemets simples** pour empêcher Docker Compose d'interpréter les `$`) :

```bash
docker run --rm caddy:2-alpine caddy hash-password --plaintext 'votre-mot-de-passe'
```

```env
DOMAIN=briefing.example.com
CORS_ORIGINS=https://briefing.example.com
BASIC_AUTH_USER=admin
BASIC_AUTH_HASH='$2a$14$...'
```

> Si `BASIC_AUTH_HASH` est vide hors `localhost`, Caddy refuse par sécurité l'accès aux routes privées (`401 Unauthorized`).

## Variables d'environnement

### Docker (racine `.env`)

| Variable | Description | Défaut |
| --- | --- | --- |
| `DOMAIN` | Domaine public utilisé par Caddy (`localhost` en local) | `localhost` |
| `APP_ENV` | `development` \| `production` | `production` |
| `DATABASE_URL` | URL SQLite (dans le volume Docker) | `sqlite:///./data/briefing.db` |
| `CORS_ORIGINS` | Origines autorisées, séparées par des virgules | — |
| `GEMINI_API_KEY` | Clé API Gemini (requise pour la synthèse) | — |
| `GEMINI_MODEL` | Modèle Gemini | `gemini-2.5-flash` |
| `GEMINI_FALLBACK_MODEL` | Modèle Gemini de repli optionnel en cas de `503` / `429` | — |
| `GEMINI_THINKING_BUDGET` | Budget de tokens de réflexion (`0` = désactivé ou `MINIMAL` sur Gemini 3+, `-1` = auto, vide = défaut SDK) | `0` |
| `BASIC_AUTH_USER` | Identifiant HTTP Basic pour Caddy (hors `localhost`) | `admin` |
| `BASIC_AUTH_HASH` | Hash bcrypt généré par `caddy hash-password`, entre guillemets simples (`'$2a$14$...'`) | — |

### Backend local (`backend/.env`)

Mêmes clés principales (`APP_ENV`, `DATABASE_URL`, `CORS_ORIGINS`, `GEMINI_API_KEY`, `GEMINI_MODEL`, `GEMINI_FALLBACK_MODEL`, `GEMINI_THINKING_BUDGET`) avec des valeurs adaptées au développement.

> Ne jamais committer `.env` ni le fichier `.db` : ils sont déjà ignorés par Git.

## API

Toutes les routes métier sont préfixées par `/api`.

| Méthode | Route | Description |
| --- | --- | --- |
| `GET` | `/health` | État du service et réglages SQLite (`WAL`, `foreign_keys`). |
| `GET` | `/api/themes` | Liste ordonnée des thèmes et de leurs sous-thèmes. |
| `POST` | `/api/themes` | Crée un thème. |
| `POST` | `/api/themes/from-topics` | Crée un thème regroupant deux sujets indépendants existants. |
| `PUT` | `/api/themes/reorder` | Réordonne les thèmes. |
| `GET` | `/api/themes/{id}` | Édition composée SWR d'un thème (sections + temps de lecture cumulé). |
| `PATCH` | `/api/themes/{id}` | Renomme un thème, bascule `is_public` (avec cascade optionnelle aux sous-thèmes). |
| `DELETE` | `/api/themes/{id}` | Supprime un thème (détache ou supprime ses sous-thèmes via `delete_subtopics`). |
| `GET` | `/api/topics` | Liste des sujets/sous-thèmes avec leur nombre de sources. |
| `POST` | `/api/topics` | Crée un sujet ou sous-thème (`theme_id`, `max_cards`). |
| `PUT` | `/api/topics/reorder` | Réordonne les sujets d'un groupe (`theme_id` ou sujets indépendants). |
| `PUT` | `/api/topics/{id}/move` | Déplace atomiquement un sujet/sous-thème vers un thème (ou en indépendant) à une position donnée. |
| `GET` | `/api/topics/{id}` | Détail d'un sujet et ses sources. |
| `PATCH` | `/api/topics/{id}` | Renomme un sujet, bascule `is_public`, modifie `theme_id` ou `max_cards`. |
| `DELETE` | `/api/topics/{id}` | Supprime un sujet (conserve les sources encore partagées, purge les orphelines). |
| `POST` | `/api/topics/{id}/sources` | Attache une source RSS/Atom ou GitHub. |
| `POST` | `/api/topics/{id}/sources/keyword` | Crée et attache un flux Google News RSS à partir d'un mot-clé (`fr`/`en`). |
| `PATCH` | `/api/topics/{id}/sources/{source_id}` | Modifie le titre et/ou `is_private` d'une source sans la détacher. |
| `POST` | `/api/topics/{id}/sources/discover` | Découvre et valide des flux publics pertinents via Gemini + Grounding. |
| `DELETE` | `/api/topics/{id}/sources/{source_id}` | Détache une source du sujet (et purge la source si elle n'est plus liée). |
| `GET` | `/api/topics/{id}/briefing` | Dernière édition en cache (`204` si aucune). |
| `POST` | `/api/topics/{id}/briefing/refresh` | Collecte + synthèse, flux **SSE**. |
| `GET` | `/api/topics/{id}/briefings` | Historique paginé (`limit`, `offset`). |
| `GET` | `/api/public/{slug}` | Sujet public en lecture seule (coût nul ; bloqué si son thème parent est privé). |
| `POST` | `/api/public/{slug}/clone` | Clone un sujet public et ses sources non privées (protégé par `basic_auth` hors `localhost`). |
| `GET` | `/api/public/themes/{slug}` | Thème public composé en lecture seule (`/p/theme/{slug}`, sous-thèmes publics uniquement). |
| `POST` | `/api/public/themes/{slug}/clone` | Clone un thème public, ses sous-thèmes publics et leurs sources non privées. |

### Événements SSE de `refresh`

`status` → `source_done` (par source) → `card` (par carte) → `done`, ou `error`. Si tout est inchangé, `done` revient avec `skipped: true` et l'édition en cache.

## Tests & qualité

```bash
# Backend
cd backend
pytest -v
ruff check app tests

# Frontend
cd frontend
npm run lint
npm test
npm run build
```

Les tests sont isolés (mocks HTTP, aucun appel réseau réel ni appel Gemini payant par défaut). Un utilitaire CLI permet de tester le fetcher à la demande :

```bash
python -m app.services.fetcher --dry-run "https://github.com/fastapi/fastapi"
```

## Documentation

- [`PROJECT.md`](PROJECT.md) — vision produit, périmètre, modèle de données et feuille de route V1.
- [`docs/ROADMAP.md`](docs/ROADMAP.md) — feuille de route post-V1 : correctifs prioritaires, quick wins, évolutions et dettes techniques.
- [`.agent/rules/project-rules.md`](.agent/rules/project-rules.md) — règles de code, coûts API, paywalls et workflow Git.
- [`.agent/workflows/`](.agent/workflows/) — procédures de développement, de release Docker et de test du fetcher.

## État du projet

Backend (sujets, sources, cache SWR, historique, synthèse IA, streaming SSE, routes publiques), frontend minimaliste et déploiement Docker/Caddy sont en place. Les correctifs et évolutions identifiés pour l'usage quotidien sont suivis dans [`docs/ROADMAP.md`](docs/ROADMAP.md) (et la découverte assistée de sources dans [`PROJECT.md`](PROJECT.md)).
