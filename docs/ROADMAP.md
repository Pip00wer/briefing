# Feuille de route & correctifs

Ce document recense les chantiers prioritaires identifiés suite à l'audit du dépôt pour fiabiliser l'usage quotidien solo (newsletters RSS, flux d'actualités et sources Google News par mot-clé), maîtriser les coûts Gemini et encadrer la dette technique.

> Pour la vision produit et les principes non négociables (pas de compteurs de non-lus, respect strict des paywalls, budget API minimal), voir [`PROJECT.md`](../PROJECT.md).

---

## Priorité 1 — Assainissement du pipeline `fetcher.py` (tâche de départ)

**Objectif :** Corriger d'un coup les lenteurs de collecte, les requêtes inutiles sur les newsletters complètes et les faux badges paywall 🔒 sur Google News RSS, sans modification de schéma SQLite.

**Complexité estimée :** Moyenne (2 à 3 h, tests inclus).

**Fichiers concernés :**
- [`backend/app/services/fetcher.py`](../backend/app/services/fetcher.py)
- [`backend/tests/test_fetcher.py`](../backend/tests/test_fetcher.py)

**Actions :**
- [x] **Sauter le fetch HTML pour les newsletters déjà complètes** : dans `_extract_item_content`, court-circuiter `safe_get` lorsque le texte RSS nettoyé (`<content:encoded>` / `<description>`) atteint ou dépasse `MAX_ITEM_CHARS` (ou un seuil ~600–1 200 car.) afin d'éviter la latence et les faux `403` Cloudflare.
- [x] **Traitement dédié des flux Google News (`news.google.com/rss/articles/*`)** : ne pas tenter de scraper ces pages wrapper JS ; utiliser directement le titre, le chapô RSS et le nom d'éditeur issu du flux.
- [x] **Paralléliser l'extraction des articles** : dans `fetch_source`, remplacer la boucle séquentielle sur `_extract_item_content` par une exécution bornée via `asyncio.Semaphore`.
- [x] **Supprimer les faux positifs paywall** : ne poser `is_paywall = True` que sur de vrais signaux (`_PAYWALL_STATUS_CODES` ou `_PAYWALL_PATTERNS`), et non sur un échec générique ou un contenu court de `trafilatura`.
- [x] **Couvrir ces cas dans les tests** : ajouter/adapter les tests isolés dans `backend/tests/test_fetcher.py` (newsletters complètes, URLs Google News, extraction concurrente, distinction échec `trafilatura` vs paywall réel).

---

## Quick wins (< 15 min)

**Objectif :** Éliminer les petits bugs visuels, incohérences de configuration et surcoûts évitables en quelques minutes.

**Complexité estimée :** Très faible (< 15 min chacun).

- [x] **Retirer la double icône du badge Paywall** — *Complexité : ~5 min*
  - **Objectif :** Afficher uniquement `<LockIcon />` (ou uniquement l'emoji `🔒`) au lieu des deux côte à côte.
  - **Fichier :** [`frontend/src/components/BriefingCardItem.tsx`](../frontend/src/components/BriefingCardItem.tsx)
- [x] **Persister le sujet actif dans `localStorage`** — *Complexité : ~10 min*
  - **Objectif :** Retrouver automatiquement la dernière rubrique consultée au rechargement de l'application au lieu de retomber sur le premier sujet de la liste.
  - **Fichier :** [`frontend/src/components/TopicWorkspace.tsx`](../frontend/src/components/TopicWorkspace.tsx)
- [x] **Désactiver ou plafonner le *thinking* par défaut sur `gemini-2.5-flash`** — *Complexité : ~10 min*
  - **Objectif :** Réduire la latence SSE et la facture de tokens de sortie en passant `thinking_config=types.ThinkingConfig(thinking_budget=0)` (ou un plafond configurable) dans `GenerateContentConfig`.
  - **Fichiers :** [`backend/app/services/summarizer.py`](../backend/app/services/summarizer.py), [`backend/app/config.py`](../backend/app/config.py)
- [x] **Aligner la config locale Docker et l'état du bouton Actualiser** — *Complexité : ~15 min*
  - **Objectif :** Harmoniser `DOMAIN` et `CORS_ORIGINS` dans `.env.example`, ne pas envoyer `Strict-Transport-Security` en local sur `localhost` dans `Caddyfile`, et désactiver le bouton *Actualiser* quand `topicDetail.sources.length === 0`.
  - **Fichiers :** [`.env.example`](../.env.example), [`Caddyfile`](../Caddyfile), [`frontend/src/components/TopicWorkspace.tsx`](../frontend/src/components/TopicWorkspace.tsx)

---

## Évolutions à fort impact

**Objectif :** Améliorer la pertinence quotidienne des éditions, limiter la consommation de tokens et rendre la gestion des flux transparente.

- [x] **Déduplication inter-éditions réelle & filtre de fraîcheur** — *Complexité : Faible à Moyenne (1,5 à 3 h)*
  - **Objectif :** Éviter de renvoyer à Gemini les items non cités dans la dernière édition en construisant `known_urls` sur les *N* dernières éditions (ou un cache dédié par sujet), normaliser les URLs (suppression des paramètres `utm_*`, `fbclid`, etc.), trier les entrées par `published_at` décroissant et filtrer les articles trop anciens (ex. > 72 h / 7 j avec fallback si la date est absente).
  - **Fichiers :** [`backend/app/routers/briefings.py`](../backend/app/routers/briefings.py), [`backend/app/services/fetcher.py`](../backend/app/services/fetcher.py), [`backend/app/utils.py`](../backend/app/utils.py), [`backend/app/models.py`](../backend/app/models.py)
- [ ] **Plafonnement/équilibrage du prompt Gemini & bouton « Tout actualiser »** — *Complexité : Faible à Moyenne (2 à 3 h)*
  - **Objectif :** Limiter le prompt à 25–30 items maximum échantillonnés en *round-robin* par source (les plus récents en premier) pour qu'un flux bavard ne noie pas une newsletter, et ajouter un bouton manuel « Tout actualiser » côté frontend qui enchaîne les sujets séquentiellement à la demande (sans tâche de fond automatique).
  - **Fichiers :** [`backend/app/services/summarizer.py`](../backend/app/services/summarizer.py), [`backend/app/routers/briefings.py`](../backend/app/routers/briefings.py), [`frontend/src/components/TopicWorkspace.tsx`](../frontend/src/components/TopicWorkspace.tsx)
- [ ] **Santé persistée des sources & édition rapide dans `SourcesPanel`** — *Complexité : Moyenne (2 à 3 h)*
  - **Objectif :** Enregistrer `last_error` / `last_error_at` sur `Source` pour signaler durablement les flux cassés dans `SourcesPanel` (au lieu d'une erreur éphémère uniquement pendant le stream), et exposer `PATCH /api/topics/{id}/sources/{source_id}` pour renommer une source ou basculer `is_private` sans devoir la détacher.
  - **Fichiers :** [`backend/app/models.py`](../backend/app/models.py), [`backend/app/database.py`](../backend/app/database.py), [`backend/app/schemas.py`](../backend/app/schemas.py), [`backend/app/routers/briefings.py`](../backend/app/routers/briefings.py), [`backend/app/routers/topics.py`](../backend/app/routers/topics.py), [`frontend/src/components/SourcesPanel.tsx`](../frontend/src/components/SourcesPanel.tsx), [`frontend/src/components/RefreshProgress.tsx`](../frontend/src/components/RefreshProgress.tsx)

---

## Dettes techniques et risques à suivre

- [ ] **Cache HTTP `ETag` / `Last-Modified` partagé globalement sur `sources`** — *Complexité : Moyenne*
  - **Risque :** Si deux sujets partagent la même URL RSS, l'actualisation du sujet A met à jour `etag` / `last_modified` ; le sujet B reçoit ensuite `304 Not Modified` (`items=[]`) et reste sans articles tant que le flux ne change pas.
  - **Fichiers :** [`backend/app/models.py`](../backend/app/models.py), [`backend/app/routers/briefings.py`](../backend/app/routers/briefings.py)
- [ ] **Rigidité de `_reconcile_output`, absence de backoff `429` et de verrou concurrent** — *Complexité : Faible à Moyenne*
  - **Risque :** Une légère variation d'URL par Gemini fait échouer la réconciliation exacte (`by_url.get(url)`), doublant le coût via retry ; aucun backoff exponentiel sur `429 RESOURCE_EXHAUSTED` ni verrou par `topic_id` contre deux rafraîchissements simultanés.
  - **Fichiers :** [`backend/app/services/summarizer.py`](../backend/app/services/summarizer.py), [`backend/app/routers/briefings.py`](../backend/app/routers/briefings.py)
- [ ] **Évolution du schéma SQLite, rétention des éditions et sources orphelines** — *Complexité : Faible à Moyenne*
  - **Risque :** `init_db()` repose uniquement sur `create_all` (pas de migrations `ALTER TABLE` idempotentes au démarrage) ; `briefings` croît sans purge et `delete_topic` / `detach_source` laissent des lignes orphelines dans `sources`.
  - **Fichiers :** [`backend/app/database.py`](../backend/app/database.py), [`backend/app/routers/topics.py`](../backend/app/routers/topics.py), [`backend/app/routers/briefings.py`](../backend/app/routers/briefings.py)
- [x] **Protection Caddy en cas d'exposition sur un VPS public** — *Complexité : Faible (< 30 min)*
  - **Risque :** Les routes d'écriture et `/refresh` n'ont pas d'authentification ; sur un domaine public, protéger tout ce qui n'est pas `/api/public/*` ni `/p/*` avec `basic_auth` dans Caddy évite toute consommation non autorisée de l'API Gemini.
  - **Fichier :** [`Caddyfile`](../Caddyfile)
- [ ] **`USER_AGENT` générique et erreurs RSS silencieuses** — *Complexité : Faible*
  - **Risque :** Certains sites/newsletters bloquent (`403`) le `USER_AGENT` actuel ou renvoient du HTML rendu uniquement côté client sans visibilité durable côté utilisateur.
  - **Fichier :** [`backend/app/services/fetcher.py`](../backend/app/services/fetcher.py)
