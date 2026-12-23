# Plan d’action V1.1 → V2

Feuille de route opérationnelle issue de l’audit V1 et des arbitrages produit/architecture.

> Pour la vision produit et les principes non négociables (zéro compteur de non-lus, respect strict des paywalls, budget API minimal), voir [`PROJECT.md`](../PROJECT.md).

---

## Arbitrages validés (cap V2)

- **Usage & hébergement :** solo sur serveur 24/7 privé (VPS ou mini-PC) exposé uniquement via **Tailscale** (zéro port public, pas de multi-utilisateurs, pas d’investissement supplémentaire sur `/p/*` hors Tailnet).
- **Budget IA :** **0 €** (tier gratuit Google AI Studio). Le backend doit appliquer strictement les plafonds `AIModelLimit` (RPM/TPM/RPD) et éviter tout retry ou scraping inutile.
- **Livraison quotidienne :** édition matinale **pré-générée côté serveur** (horaire global configurable, ex. `06:30 Europe/Paris`) avec **cadence par sujet** (`daily` / `weekly` / `manual`), suivie d’une notification courte optionnelle via **ntfy** pointant vers l’URL Tailscale.
- **Qualité éditoriale :** mémoire inter-éditions légère (titres des cartes récentes dans le prompt) + consigne éditoriale et langue configurables par sujet.
- **Hygiène technique :**
  - **Inclus :** backup SQLite compatible WAL, rétention des anciens briefings, purge des sources orphelines, découpage ciblé de `TopicWorkspace.tsx` avant les nouveaux écrans V2.
  - **Écarté pour l’instant :** Alembic (conserver des migrations SQLite idempotentes légères dans `database.py`), embeddings/RAG, streaming JSON partiel, Playwright/contournement de paywall, multi-tenant.

---

## Phase 1 — V1.1 : Fiabilisation & Quick Wins (avant la V2)

**Objectif :** Corriger les bugs silencieux, couper le scraping inutile et assainir le cycle de vie SQLite avant d’automatiser la collecte sur un serveur 24/7.

### PR 1.1 — Éviter le scraping HTML des articles déjà vus & détecter les flux invalides
- **Impact :** Latence divisée par 3–5 sur les flux sans `304`, beaucoup moins de `403` éditeurs, fin des sources « vertes mais mortes ».
- **Effort estimé :** ~2–3 h.
- **Fichiers :**
  - [`backend/app/services/fetcher.py`](../backend/app/services/fetcher.py)
  - [`backend/app/routers/briefings.py`](../backend/app/routers/briefings.py)
  - [`backend/tests/test_fetcher.py`](../backend/tests/test_fetcher.py)
  - [`backend/tests/test_summarizer_and_sse.py`](../backend/tests/test_summarizer_and_sse.py)
- **Actions :**
  - [x] Ajouter `skip_urls: AbstractSet[str] = frozenset()` à `fetch_source()` et filtrer les entrées déjà connues (après `normalize_article_url`) **avant** `_extract_item_content` (`safe_get` + `trafilatura`).
  - [x] Passer `known_urls` depuis `refresh_topic_briefing()` dans `briefings.py`.
  - [x] Dans `fetch_source()`, retourner `status="error"` explicite quand `parsed.bozo` est vrai avec `0` entrée (ou quand la réponse `200` est du HTML sans flux RSS/Atom valide), afin d’alimenter `Source.last_error` au lieu de marquer la source OK.
  - [x] Couvrir les deux cas dans `test_fetcher.py` (aucun `safe_get` article pour une URL déjà connue ; page HTML 200 → `status="error"`).

### PR 1.2 — Validation réelle des flux dans la découverte IA (`discoverer.py`)
- **Impact :** Élimine les suggestions 404 ou non-RSS (notamment en fallback sans Grounding).
- **Effort estimé :** ~2 h.
- **Fichiers :**
  - [`backend/app/services/discoverer.py`](../backend/app/services/discoverer.py)
  - [`backend/tests/test_source_discovery.py`](../backend/tests/test_source_discovery.py)
- **Actions :**
  - [x] Après `validate_url_ssrf`, sonder chaque candidat en parallèle (avec `asyncio.Semaphore`, timeout court ~5 s, `fetch_articles=False`) via `safe_get` + `feedparser.parse`.
  - [x] Écarter les candidats en erreur HTTP (`>= 400`), non-RSS (`bozo` sans entrées / HTML) ou timeout ; récupérer au passage le vrai titre du flux s’il manque.
  - [x] Adapter les tests hors-ligne dans `test_source_discovery.py`.

### PR 1.3 — Correction du cache `ETag`/`Last-Modified` partagé, normalisation URL & hygiène SQLite
- **Impact :** Débloque les sources partagées entre sujets et le clonage, évite des retries Gemini inutiles et empêche SQLite de grossir indéfiniment.
- **Effort estimé :** ~3 h.
- **Fichiers :**
  - [`backend/app/models.py`](../backend/app/models.py)
  - [`backend/app/database.py`](../backend/app/database.py)
  - [`backend/app/utils.py`](../backend/app/utils.py)
  - [`backend/app/routers/briefings.py`](../backend/app/routers/briefings.py)
  - [`backend/app/routers/topics.py`](../backend/app/routers/topics.py)
  - [`backend/tests/test_briefings_cache.py`](../backend/tests/test_briefings_cache.py)
  - [`backend/tests/test_topics.py`](../backend/tests/test_topics.py)
- **Actions :**
  - [x] Déplacer l’état de cache conditionnel (`etag`, `last_modified`, `last_fetched_at`) par couple `(topic_id, source_id)` sur `TopicSource` (avec migration idempotente dans `init_db()`), tout en conservant `last_error` / `last_error_at` sur `Source`. *(Deux sujets partageant une URL ou un sujet cloné ne s’écrasent plus leurs `304`.)*
  - [x] Durcir `normalize_article_url()` dans `utils.py` (normalisation du slash final hors racine et préfixe `www.`) pour fiabiliser `known_urls` et `_reconcile_output()`.
  - [x] Appliquer une rétention automatique dans `_persist_briefing_and_sources()` (conserver les `30` derniers briefings par sujet).
  - [x] Purger les lignes `Source` orphelines (aucun `TopicSource` associé) lors de `detach_source()` et `delete_topic()`.

---

## Phase 2 — V2.0 : Édition matinale autonome & qualité éditoriale

**Objectif :** Transformer l’app en un journal quotidien autonome sur serveur 24/7 (0 € de coût IA), prêt au réveil et meilleur à la lecture.

### PR 2.1 — Qualité éditoriale : mémoire inter-éditions, déduplication inter-sujets & consignes par sujet
- **Impact :** Très élevé sur le plaisir de lecture quotidien (fin des redites d’un jour sur l’autre et des doublons entre rubriques généralistes/spécialisées, synthèse adaptée à chaque sujet).
- **Effort estimé :** ~1 jour.
- **Fichiers :**
  - [`backend/app/models.py`](../backend/app/models.py)
  - [`backend/app/database.py`](../backend/app/database.py)
  - [`backend/app/schemas.py`](../backend/app/schemas.py)
  - [`backend/app/services/summarizer.py`](../backend/app/services/summarizer.py)
  - [`backend/app/services/discoverer.py`](../backend/app/services/discoverer.py)
  - [`backend/app/routers/topics.py`](../backend/app/routers/topics.py)
  - [`backend/app/routers/themes.py`](../backend/app/routers/themes.py)
  - [`backend/app/routers/briefings.py`](../backend/app/routers/briefings.py)
  - [`frontend/src/types/api.ts`](../frontend/src/types/api.ts)
  - [`frontend/src/components/TopicWorkspace.tsx`](../frontend/src/components/TopicWorkspace.tsx)
  - [`frontend/src/components/SourcesPanel.tsx`](../frontend/src/components/SourcesPanel.tsx)
- **Actions :**
  - [x] Ajouter sur `Topic` deux colonnes optionnelles (migrations idempotentes dans `database.py`) :
    - `editorial_focus: str | None` (ex. « focus technique & business, ignorer les rumeurs », max 300 car.) ;
    - `language: Literal["fr", "en"] = "fr"`.
  - [x] Extraire les titres (et date) des cartes des `2` dernières éditions du sujet (`previous_headlines`, plafonné à `10` titres) et les injecter dans le prompt utilisateur de `summarizer.py` avec consigne stricte : *« Sujets déjà couverts récemment : ne les reprends que s’il y a un développement factuel nouveau »*.
  - [x] Déduplication sémantique inter-sujets (tout l’espace de travail) : extraire les titres récents des autres sujets sur les dernières `48 h` (`cross_topic_headlines`, plafonné à `20` titres, annotés `[Rubrique] Titre`) et les injecter dans le prompt avec consigne nuancée (privilégier d’autres sujets sauf angle spécialisé/distinct).
  - [x] Injecter `editorial_focus` et `language` dans `build_system_instruction()` et exposer les réglages dans l’en-tête de `TopicWorkspace.tsx`.
  - [x] Garde-fou sources partagées : exposer `shared_with_topics` sur `SourceRead` (routes privées uniquement), afficher un badge discret `Aussi dans : …` dans `SourcesPanel.tsx` et exclure les URLs déjà suivies dans l’espace de travail lors de la découverte IA.
  - [x] Tests unitaires migration, prompt, SSE, découverte IA et API CRUD dans `test_health_and_db.py`, `test_summarizer_and_sse.py`, `test_source_discovery.py` et `test_topics.py`.

### PR 2.2 — Découpage ciblé de `TopicWorkspace.tsx` (préparation UI V2)
- **Impact :** Réduit le risque de régression avant d’ajouter les contrôles de cadence, planification et consignes éditoriales.
- **Effort estimé :** ~3–4 h.
- **Fichiers :**
  - [`frontend/src/components/TopicWorkspace.tsx`](../frontend/src/components/TopicWorkspace.tsx)
  - Nouveaux hooks dans `frontend/src/lib/` : `useBriefingStream.ts`, `useBatchRefresh.ts`, `useWorkspaceData.ts`
- **Actions :**
  - [ ] Extraire la logique SSE mono-sujet (`useBriefingStream`), la file séquentielle (`useBatchRefresh`) et le chargement/mutations thèmes+sujets (`useWorkspaceData`) hors de `TopicWorkspace.tsx`.
  - [ ] Conserver 100 % du comportement actuel validé par `npm run lint`, `npm test` et `npm run build`.

### PR 2.3 — Application réelle des quotas `AIModelLimit` & service d’exécution de refresh réutilisable
- **Impact :** Garde-fou indispensable pour le tier gratuit Gemini avant d’activer un scheduler automatique.
- **Effort estimé :** ~0,5–1 jour.
- **Fichiers :**
  - [`backend/app/services/ai_models.py`](../backend/app/services/ai_models.py)
  - [`backend/app/services/refresh_runner.py`](../backend/app/services/refresh_runner.py) *(nouveau, extrait de `routers/briefings.py`)*
  - [`backend/app/routers/briefings.py`](../backend/app/routers/briefings.py)
- **Actions :**
  - [ ] Extraire le pipeline collecte → filtre incrémental → synthèse → persistance dans un service `refresh_runner.py` utilisable à la fois par la route SSE et par le scheduler serveur (sans dupliquer la logique).
  - [ ] Ajouter un garde-fou de quota dans `ai_models.py` (`check_model_budget(session, model_name)`) basé sur `AIModelLimit` + `AIUsageLog` :
    - si `rpd_used >= rpd_limit` sur le modèle principal : basculer directement sur `fallback_model` s’il a encore du budget, sinon interrompre proprement le batch planifié sans envoyer d’appel voué au `429` ;
    - si `rpm_used >= rpm_limit` (ou `tpm_used >= tpm_limit`) : attendre la fenêtre glissante (60 s) dans le scheduler plutôt que de déclencher une cascade de `429`.
  - [ ] Mettre à jour le bandeau d’info dans `ModelsPanel.tsx` pour refléter que les plafonds sont désormais respectés par le scheduler.

### PR 2.4 — Scheduler matinal serveur (cadence par sujet) + notification `ntfy`
- **Impact :** Cœur de la V2 — ton journal est prêt chaque matin sur ton serveur 24/7 avant même d’ouvrir l’app.
- **Effort estimé :** ~1–1,5 jour.
- **Fichiers :**
  - [`backend/app/models.py`](../backend/app/models.py) (`ScheduleSettings` singleton + `Topic.refresh_cadence`: `daily` | `weekly` | `manual`)
  - [`backend/app/services/scheduler.py`](../backend/app/services/scheduler.py) *(tâche `asyncio` dans le `lifespan` FastAPI, fuseau `Europe/Paris` via `zoneinfo`, zéro dépendance lourde)*
  - [`backend/app/services/notifier.py`](../backend/app/services/notifier.py) *(client `ntfy` en ~40 lignes via `httpx` : titre, résumé court « X sujets mis à jour · Y min de lecture », en-tête `Click` vers l’URL Tailscale)*
  - [`backend/app/routers/schedule.py`](../backend/app/routers/schedule.py) *(lecture/édition horaire global, jour hebdo, état du dernier run, bouton « Tester la notif »)*
  - Frontend : réglages de cadence par sujet (`Quotidien` / `Hebdo` / `Manuel`) + bloc « Édition automatique » dans le panneau paramètres/modèles.
- **Actions :**
  - [ ] Ajouter `refresh_cadence` sur `Topic` (défaut `daily` pour les sujets avec sources, configurable en `weekly` ou `manual`).
  - [ ] Créer la table singleton `schedule_settings` (`enabled`, `run_time` ex. `06:30`, `timezone` ex. `Europe/Paris`, `weekly_day` ex. `0` lundi/dimanche, `last_run_at`, `last_run_summary_json`).
  - [ ] Exécuter le run matinal séquentiellement avec espacement respectueux des quotas (RPM/RPD), verrous `topic_refresh_locks`, et persistance d’un compte-rendu (`updated`, `skipped`, `errors`, `quota_stopped`).
  - [ ] Configurer `ntfy` via `.env` (`NTFY_URL`, `NTFY_TOPIC`, `NTFY_TOKEN` optionnel, `PUBLIC_APP_URL` = ton URL `.ts.net`) ; n’envoyer la notif que si au moins 1 sujet a été mis à jour (ou en cas d’erreur critique).
  - [ ] Tests unitaires sur le calcul du prochain créneau (y compris changement d’heure été/hiver `Europe/Paris`), le filtrage `daily`/`weekly`/`manual`, le respect du quota et l’envoi `ntfy` mocké.

### PR 2.5 — Procédure & script de sauvegarde SQLite pour serveur 24/7
- **Impact :** Sécurise tes sujets, sources et historiques avant/après la migration vers un serveur 24/7.
- **Effort estimé :** ~2 h.
- **Fichiers :**
  - `scripts/backup-sqlite.sh` *(nouveau)*
  - [`docs/TAILSCALE.md`](../docs/TAILSCALE.md)
- **Actions :**
  - [ ] Écrire un script simple utilisant `sqlite3 /app/data/briefing.db ".backup ..."` (sûr à chaud en mode `WAL`) + compression `gzip` + rotation (ex. 14 jours conservés).
  - [ ] Documenter la ligne `cron` serveur + la commande de restauration dans `docs/TAILSCALE.md`.

---

## Phase 3 — V2.1 : Confort & portabilité (optionnel après 2–4 semaines d’usage)

- [ ] **Import / Export OPML** (`GET /api/opml/export`, `POST /api/opml/import`) : sauvegarde portable de tous tes flux par thème/sujet et import en lot depuis un autre lecteur RSS.
- [ ] **Batch refresh exécuté côté serveur à la demande** : si tu lances encore souvent « Tout actualiser » manuellement depuis le téléphone, déporter la file d’exécution de `batchRefresh.ts` vers un job serveur pour survivre au verrouillage de l’écran.
- [ ] **Poids de fraîcheur dans le prompt** : signaler explicitement les articles < 24 h vs > 72 h si tu observes à l’usage que de vieux billets prennent la place d’actu chaude.

---

## Archive — V1 complétée

Les chantiers de la V1 et du premier cycle de stabilisation sont tous livrés :
- [x] Pipeline `fetcher.py` assaini (court-circuit newsletters complètes, Google News RSS dédié, concurrence bornée, suppression faux positifs paywall).
- [x] Quick wins V1 (icône paywall unique, persistance sujet actif, `thinking_budget=0`, alignement Docker/Caddy, bouton Actualiser désactivé sans source).
- [x] Déduplication inter-éditions par URL (`seen_urls_json` sur 10 éditions), filtre fraîcheur 7 j, échantillonnage *round-robin* (25 items max), bouton « Tout actualiser ».
- [x] Santé persistée des sources (`last_error` / `last_error_at`), édition rapide `PATCH /sources/{id}`, backoff `429`/`503`, verrou concurrent par sujet.
- [x] Hiérarchie Thèmes → Sous-thèmes, drag-and-drop, pagination éditoriale, panneau Modèles IA, protection `basic_auth` Caddy et déploiement sidecar Tailscale.
