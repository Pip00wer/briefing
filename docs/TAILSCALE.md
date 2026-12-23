# Déploiement privé avec Tailscale (sidecar Docker)

Ce guide explique comment exposer **Briefing Personnel** sur votre téléphone (dès aujourd'hui depuis votre Mac) puis sur un futur serveur Linux, **sans ouvrir aucun port** sur votre box, votre réseau local ou Internet.

## Principes de sécurité retenus

- **Zéro port exposé sur l'hôte** : [`docker-compose.tailscale.yml`](../docker-compose.tailscale.yml) supprime totalement les ports `80`/`443` du [`docker-compose.yml`](../docker-compose.yml) de base.
- **Sidecar isolé en mode userspace** : le conteneur `tailscale` tourne avec `TS_USERSPACE=true` (pas de `/dev/net/tun`, pas de privilège `NET_ADMIN`) et `TS_ACCEPT_DNS=false` (le DNS Docker `backend:8000` reste intact).
- **100 % privé, sans Funnel** : [`tailscale/serve.json`](../tailscale/serve.json) fixe explicitement `"AllowFunnel": false`.
- **Défense en profondeur** : [`Caddyfile.tailscale`](../Caddyfile.tailscale) écoute uniquement sur `127.0.0.1:8080` dans le namespace réseau du sidecar, active HSTS, `CSP`, `COOP`/`CORP`, bloque les mutations `Sec-Fetch-Site: cross-site` (également vérifiées côté FastAPI avec `Origin`) et impose **`basic_auth` sans exception** (aucun bypass `localhost` / `127.0.0.1`) sur toutes les routes privées et d'écriture.
- **Pages `/p/*` confinées au Tailnet** : accessibles en lecture seule sans mot de passe, uniquement depuis votre Tailnet.
- **Aucun secret Tailscale dans `.env` par défaut** : l'enrôlement se fait par lien interactif dans les logs Docker.

---

## 1. Prérequis côté Tailscale

1. Créez un compte sur [tailscale.com](https://tailscale.com/) (le plan personnel gratuit suffit).
2. Installez l'application Tailscale sur votre **téléphone** (iOS / Android) et connectez-vous au même compte.
   *(Optionnel : installez aussi Tailscale sur votre Mac si vous voulez ouvrir l'URL `.ts.net` depuis votre Mac.)*
3. Dans la console d'administration Tailscale → **DNS** :
   - Vérifiez que **MagicDNS** est activé.
   - Activez **HTTPS Certificates** (*Enable HTTPS*) — obligatoire pour que Tailscale Serve génère le certificat TLS automatique de `briefing.<tailnet>.ts.net`.

---

## 2. Préparer `.env`

1. Générez un hash bcrypt pour l'authentification HTTP Basic (obligatoire en mode Tailscale) :

   ```bash
   docker run --rm caddy:2-alpine caddy hash-password --plaintext 'votre-mot-de-passe-fort'
   ```

2. Renseignez ces variables dans votre `.env` local (entourez impérativement le hash de **guillemets simples `'...'`** pour éviter l'interpolation des `$` par Docker Compose) :

   ```env
   BASIC_AUTH_USER=admin
   BASIC_AUTH_HASH='$2a$14$...'
   TS_HOSTNAME=briefing
   ```

   *(Ne committez jamais `.env`.)*

---

## 3. Démarrer la stack en mode Tailscale

```bash
docker compose -f docker-compose.yml -f docker-compose.tailscale.yml config -q
docker compose -f docker-compose.yml -f docker-compose.tailscale.yml up -d --build
```

Récupérez ensuite le lien de connexion interactif du nœud `briefing` :

```bash
docker compose -f docker-compose.yml -f docker-compose.tailscale.yml logs -f tailscale
```

Ouvrez l'URL `https://login.tailscale.com/a/...` affichée dans les logs et validez l'ajout de la machine **`briefing`**.

---

## 4. Aligner `DOMAIN` et `CORS_ORIGINS`

Une fois la machine connectée, relevez son nom complet (ex. `briefing.mon-tailnet.ts.net`) dans la console Tailscale ou via :

```bash
docker compose -f docker-compose.yml -f docker-compose.tailscale.yml exec tailscale tailscale status
```

Mettez à jour `.env` puis recréez `backend` et `caddy` pour prendre en compte les nouvelles origines CORS :

```env
DOMAIN=briefing.mon-tailnet.ts.net
CORS_ORIGINS=https://briefing.mon-tailnet.ts.net
```

```bash
docker compose -f docker-compose.yml -f docker-compose.tailscale.yml up -d backend caddy
```

Ouvrez ensuite **`https://briefing.mon-tailnet.ts.net`** depuis votre téléphone (avec Tailscale activé). Le navigateur vous demandera l'identifiant/mot de passe HTTP Basic configuré à l'étape 2.

---

## 5. Durcir les ACL Tailscale (recommandé)

1. Dans la console Tailscale → **Access Controls**, adaptez et appliquez les règles de [`tailscale/acl.example.hujson`](../tailscale/acl.example.hujson) :
   - seuls vos appareils (`autogroup:owner`) peuvent atteindre `tag:briefing` sur `tcp:443` ;
   - `tag:briefing` ne peut initier **aucune** connexion vers vos autres appareils.
2. Ajoutez ensuite le tag au conteneur dans `.env` :

   ```env
   TS_EXTRA_ARGS=--advertise-tags=tag:briefing
   ```

   Puis recréez le sidecar **et** `caddy` (indispensable car `caddy` partage le namespace réseau de `tailscale` via `network_mode: "service:tailscale"` ; recréer `tailscale` seul laisserait `caddy` sur l'ancien namespace et provoquerait des erreurs `connection refused` vers `127.0.0.1:8080`) :

   ```bash
   docker compose -f docker-compose.yml -f docker-compose.tailscale.yml up -d --force-recreate tailscale caddy
   ```

   *(Pour éviter que la machine ne se déconnecte tous les 180 jours sur un serveur, vous pouvez aussi appliquer **Disable key expiry** sur `briefing` dans la console Tailscale — ou utiliser le tag `tag:briefing`, qui désactive déjà l'expiration par défaut.)*

---

## 6. Vérifications de sécurité

```bash
# Aucun port ne doit apparaître dans la colonne PORTS pour caddy / backend / tailscale
docker compose -f docker-compose.yml -f docker-compose.tailscale.yml ps

# Vérifier la config Serve (HTTPS actif, Funnel: false / absent)
docker compose -f docker-compose.yml -f docker-compose.tailscale.yml exec tailscale tailscale serve status
```

Depuis votre téléphone ou Mac sur le Tailnet :
- `https://briefing.<tailnet>.ts.net` doit répondre **`401 Unauthorized`** sans identifiants (et charger l'interface après authentification).
- Le streaming SSE (*Actualiser* un sujet) doit afficher les cartes progressivement sans mise en tampon.
- Un lien `/p/<slug>` public doit s'ouvrir sans mot de passe sur le Tailnet, mais rester inaccessible hors Tailnet (ex. en coupant Tailscale sur le téléphone).

---

## 7. Migration vers un serveur Linux (VPS / mini-PC)

1. Sur le serveur, clonez le dépôt et copiez `.env` (ainsi que votre sauvegarde de `briefing_data` si vous souhaitez conserver vos sujets/éditions).
2. Ne copiez **pas** `tailscale_state` si vous changez de machine : laissez le nouveau serveur s'enrôler proprement (supprimez ensuite l'ancien nœud de la console Tailscale).
3. Lancez exactement la même commande :

   ```bash
   docker compose -f docker-compose.yml -f docker-compose.tailscale.yml up -d --build
   ```

   *(Optionnel en headless : générez une **Auth Key éphémère/one-off non réutilisable** scopée sur `tag:briefing`, passez-la dans `TS_AUTHKEY` pour le 1er démarrage, puis retirez-la de `.env` une fois l'état persisté dans `tailscale_state`.)*
4. **Pare-feu serveur** : aucun port entrant `80` ou `443` n'est nécessaire pour Briefing.

---

## Revenir au mode local sans Tailscale

```bash
docker compose -f docker-compose.yml -f docker-compose.tailscale.yml down
docker compose up -d
```

Le [`docker-compose.yml`](../docker-compose.yml) par défaut écoute désormais uniquement sur **`127.0.0.1:80`** et **`127.0.0.1:443`** (jamais exposé sur le réseau local).
