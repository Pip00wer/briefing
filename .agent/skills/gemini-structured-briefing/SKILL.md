---
name: gemini-structured-briefing
description: >-
  Guide d'intégration du SDK officiel `google-genai` avec sortie JSON structurée
  Pydantic (`BriefingOutput`), troncature, fusion multi-sources, gestion des
  paywalls (badge 🔒) et streaming SSE. À activer pour toute tâche touchant
  `services/summarizer.py`, `BriefingOutput` ou le refresh SSE.
---

# Gemini Structured Briefing (`google-genai`)

## 1. SDK & modèle
- Utiliser **exclusivement** le SDK officiel `google-genai` (`from google import genai`, `from google.genai import types`), jamais l'ancien `google-generativeai`.
- Configurer le modèle via `settings.gemini_model` (modèle rapide de type Gemini Flash par défaut, ex. `gemini-2.5-flash`).
- En FastAPI async, privilégier l'interface asynchrone `client.aio.models.generate_content(...)` (ou `generate_content_stream(...)`) et réutiliser une instance client initialisée proprement.

## 2. Garde-fous avant d'appeler le LLM (coût minimal)
Avant **tout** appel à Gemini, vérifier :
1. **Route non publique :** un visiteur sur un sujet partagé (`slug` public) ne peut **jamais** déclencher `summarizer`.
2. **Incrémental strict :** si toutes les sources renvoient `304 Not Modified` ou s'il n'y a **aucun nouvel item** à synthétiser, court-circuiter immédiatement et retourner le briefing en cache.
3. **Troncature agressive :** chaque item transmis dans le prompt doit être déjà nettoyé par `trafilatura` et tronqué à **~1 200 caractères** maximum.

## 3. Schéma Pydantic strict (`BriefingOutput`)
Contraindre la sortie avec `response_mime_type="application/json"` et `response_schema=BriefingOutput` :

- `overview` (`str`) : résumé exécutif très court de l'édition (1 à 2 phrases).
- `reading_time_min` (`int`) : estimation entre `1` et `3` minutes.
- `cards` (`list[BriefingCard]`) : **1 à 5 cartes maximum**.
  - Chaque `BriefingCard` contient :
    - `title` (`str`) : titre factuel, concis (style presse).
    - `bullets` (`list[str]`) : **2 à 3 puces courtes** pour la lecture rapide.
    - `deep_dive` (`str`) : développement concis affiché au clic sur le bouton `+`.
    - `sources` (`list[SourceRef]`) : liste des sources fusionnées (`title`, `url`, `is_paywalled`, `type`).
    - `has_paywall` (`bool`) : vrai si au moins une source associée est marquée 🔒.

Valider systématiquement la réponse brute via `BriefingOutput.model_validate_json(response.text)`.

## 4. Consignes éditoriales pour le prompt système
- **Langue :** rédiger la synthèse en français clair et direct, même si les sources sont en anglais.
- **Fusion multi-sources :** regrouper les articles qui parlent du même événement dans une seule carte au lieu de lister un article par carte.
- **GitHub Releases :** traduire les changelogs techniques en impact utilisateur concret (nouveautés, correctifs majeurs, breaking changes).
- **Paywalls (🔒) :** traiter le titre + chapô RSS d'un article paywallé comme un *signal* à croiser avec les sources ouvertes ; ne **jamais** inventer ni extrapoler le contenu derrière le paywall.
- **Fidélité factuelle :** s'appuyer exclusivement sur les extraits fournis ; pas d'adjectifs sensationnalistes ni de remplissage.

## 5. Streaming SSE & robustesse
- Émettre des événements SSE typés et légers sur l'onglet actif :
  - `status` (ex. collecte des flux, synthèse en cours, aucun nouvel item)
  - `card` (émission progressive de chaque carte validée)
  - `done` (briefing complet + `id` persisté + `reading_time_min`)
  - `error` (message lisible côté UI, sans exposer de clé ni de stack trace)
- En cas d'échec ou de JSON invalide : un retry borné maximum, puis erreur propre **sans écraser** le dernier briefing valide stocké en base.
- Dans les tests unitaires, mocker systématiquement le client `google-genai` (aucun appel réseau/payant par défaut).
