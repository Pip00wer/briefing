---
name: fastapi-sqlite-patterns
description: >-
  Conventions et bonnes pratiques FastAPI + SQLite (mode WAL) + SQLModel/SQLAlchemy
  pour ce projet de briefing personnel (4 tables, SWR, SSE, cache partagé).
  À activer lors de la création ou modification de `database.py`, `models.py`,
  `schemas.py`, des routers ou des requêtes SQLite.
---

# Patterns FastAPI + SQLite (mode WAL)

## 1. Configuration SQLite recommandée
Toujours activer les `PRAGMA` à chaque nouvelle connexion (événement `connect` SQLAlchemy) :

```sql
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA busy_timeout = 5000;
PRAGMA foreign_keys = ON;
```

- Avec SQLite synchronisé (SQLModel/SQLAlchemy sync), configurer `connect_args={"check_same_thread": False}` et encapsuler l'accès DB via une dépendance `get_session`.
- Si `aiosqlite` est utilisé (`sqlite+aiosqlite:///...`), utiliser `AsyncSession` avec `expire_on_commit=False`.
- Toujours créer le dossier parent du fichier `.db` au démarrage (`lifespan`) avant `create_all`.

## 2. Schéma strict des 4 tables
Respecter exactement le périmètre défini dans `PROJECT.md` :
- `topics` : `id`, `name`, `slug` (index unique), `is_public` (bool, défaut `False`), `created_at` (UTC).
- `sources` : `id`, `url` (index unique pour le cache partagé), `type` (`"rss"` | `"github_release"`), `title` (nullable), `etag` (nullable), `last_modified` (nullable), `last_fetched_at` (UTC nullable).
- `topic_sources` : clé primaire composite `(topic_id, source_id)` avec FK vers `topics.id` et `sources.id` (`ON DELETE CASCADE`), `is_private` (bool, défaut `False`).
- `briefings` : `id`, `topic_id` (FK `ON DELETE CASCADE`, indexé avec `created_at`), `overview`, `cards_json` (JSON validé par Pydantic avant persistance), `reading_time_min`, `created_at` (UTC).

## 3. Sessions & opérations longues (CRITIQUE)
SQLite ne supporte qu'un seul écrivain à la fois :
- **Ne jamais** garder une transaction d'écriture ou une session ouverte pendant :
  - les appels réseau `httpx` / `trafilatura` ;
  - les appels `google-genai` ;
  - le streaming SSE (`StreamingResponse` / `EventSourceResponse`).
- Pattern conseillé :
  1. Ouvrir une session courte → lire les métadonnées (sujet, URLs, `etag`/`last_modified`, dernier briefing) → fermer la session.
  2. Exécuter fetch + synthèse hors transaction DB.
  3. Ouvrir une session courte → mettre à jour `etag`/`last_modified`/`last_fetched_at` et insérer le nouveau `briefing` → `commit()` → fermer.

## 4. Stale-While-Revalidate & historique
- L'endpoint principal de lecture (`GET /api/topics/{topic_id}/briefing` ou équivalent) retourne immédiatement la ligne `briefings` la plus récente (`ORDER BY created_at DESC, id DESC LIMIT 1`), ou `null` / `204` si aucun briefing n'existe encore.
- L'historique pagine les éditions antérieures sans recalcul.
- Les routes publiques par `slug` (`is_public = True`) ne font que de la lecture DB et le clonage ne copie que le `topic` + les liaisons `topic_sources` publiques (`is_private = False`).

## 5. Vérification
- Tester systématiquement `PRAGMA journal_mode;` (doit valoir `wal`).
- Vérifier qu'une suppression de `topic` cascade proprement sur `topic_sources` et `briefings`, **sans** supprimer une `source` partagée par un autre sujet.
- Vérifier les contraintes d'unicité (`topics.slug`, `sources.url`, `(topic_id, source_id)`).
