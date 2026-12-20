---
description: Règles permanentes du projet de briefing personnel (produit, coûts API, paywalls, architecture et sécurité).
---

# Règles du projet

## 1. Langue & conventions
- Code, identifiants, noms de tables/colonnes, routes API et logs techniques : **anglais**.
- Documentation produit, messages utilisateur et interface : **français**.
- Python 3.12+ typé strictement (annotations de type partout, Pydantic v2).

## 2. Principes produit intangibles
- **Zéro compteur d'articles non lus** et pas de backlog infini.
- **1 à 5 cartes max par sujet**, chacune avec **2 à 3 puces courtes** et un contenu détaillé à la demande (bouton `+`).
- L'actualisation remplace l'édition courante tout en conservant les anciennes éditions en historique.
- **Aucune fonctionnalité sociale** : pas de commentaires, likes, DM ni modération.

## 3. Respect strict des paywalls
- **Interdiction absolue** de contourner un paywall côté serveur (pas de navigateur headless furtif, pas de contournement d'en-têtes/cookies/referrer, pas d'usage d'archives/caches tiers).
- Si l'extraction `trafilatura` échoue ou est bloquée/tronquée par un paywall : utiliser uniquement le titre et le chapô du flux RSS comme signal, marquer l'item `is_paywalled = true` (badge 🔒), fusionner avec les sources ouvertes du même sujet et conserver le lien vers l'article officiel.

## 4. Maîtrise des coûts API & performance
- **Stale-While-Revalidate** : toujours servir immédiatement le dernier briefing en base à l'ouverture.
- **Cache HTTP partagé** : une même URL dans `sources` n'est téléchargée qu'une fois grâce à `etag` et `last_modified`.
- **Incrémental strict** : aucun appel à Gemini si la source renvoie `304 Not Modified` ou s'il n'y a aucun nouvel item depuis la dernière synthèse.
- **Troncature agressive** : limiter chaque item extrait à **~1 200 caractères** avant envoi au LLM.
- **Streaming SSE** : rafraîchir uniquement l'onglet actif ; ne jamais lancer de rafraîchissement global automatique en arrière-plan.
- **Routes publiques à coût nul** : les endpoints de consultation par `slug` (`is_public = true`) et de clonage ne doivent **jamais** appeler `fetcher` ni `summarizer`.

## 5. Architecture & sécurité
- Conserver un schéma SQLite sobre centré sur les 4 tables (`topics`, `sources`, `topic_sources`, `briefings`) en mode **WAL** avec `PRAGMA foreign_keys = ON`.
- Ne jamais maintenir une transaction/session SQLite ouverte pendant un appel réseau externe (`httpx` ou `google-genai`).
- Valider les URLs fournies par l'utilisateur (BYO-Sources) : schémas `http`/`https` uniquement, timeouts stricts, protection SSRF de base (refuser `localhost`, adresses privées/link-local/metadata en production).
- Ne jamais committer de secrets (`.env`, `GEMINI_API_KEY`, base SQLite de données).
- Ne pas introduire de dépendances lourdes sans justification claire.

## 6. Qualité & incréments
- Chaque brique ajoutée doit être accompagnée de tests `pytest` isolés (sans accès réseau réel ni appel payant à Gemini par défaut).
- Suivre les skills `.agent/skills/` lors de l'implémentation SQLite/FastAPI ou Gemini.
- Ne pas anticiper les étapes futures hors du périmètre demandé dans le prompt courant.

## 7. Workflow Git & Pull Requests (obligatoire)
- Ne jamais commiter ni pousser directement sur `main`.
- Toujours créer une branche dédiée depuis `main` avant de modifier des fichiers (ex. `feat/summarizer-sse`, `feat/docker-deploy`, `fix/...`).
- Une fois le code, `pytest` et `ruff check` au vert, commiter avec un message clair (Conventional Commits), pousser la branche sur `origin`, puis ouvrir une **Pull Request** vers `main` via `gh pr create --fill` (ou avec un résumé structuré des changements et des vérifications).
- Ne jamais merger soi-même la PR : laisser l’utilisateur la relire et la merger.

## 8. Mise à jour obligatoire de la documentation
Avant d'ouvrir une Pull Request, tout agent doit vérifier et appliquer les points suivants :
1. Si une route API, un modèle, une variable d'environnement, une commande ou la structure des dossiers change → mettre à jour `README.md` (et `.env.example` si une variable est ajoutée ou modifiée).
2. Si une étape de la feuille de route est terminée ou modifiée, ou si un choix d'architecture évolue → mettre à jour `PROJECT.md`.
3. Indiquer dans le compte-rendu de la PR la liste exacte des fichiers de documentation mis à jour (ou mentionner explicitement « Aucune mise à jour de doc nécessaire »).
4. Ne pas réécrire ni gonfler inutilement la documentation : uniquement les lignes impactées par le diff.
